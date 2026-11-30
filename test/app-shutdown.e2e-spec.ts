import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CACHE_MANAGER, Cache } from '@nestjs/cache-manager';
import { ThrottlerStorage } from '@nestjs/throttler';
import type Redis from 'ioredis';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { FirebaseAdminService } from '../src/firebase/firebase-admin.service';

interface NodeRedisClient {
  isOpen: boolean;
  isReady: boolean;
}

/**
 * F15: `app.close()` (chamado também pelos shutdown hooks no SIGTERM, `configureApp` com
 * `server: true`) fecha os clientes Redis criados nas factories — cache (node-redis, DB 1) e
 * throttler (ioredis, DB 2). Sem isso o processo não encerra e as conexões vazam a cada deploy.
 * O teste só **lê** os clientes internos para conferir o estado; quem fecha é a aplicação.
 * Requer Postgres + Redis (`make up`).
 */
describe('Shutdown da aplicação fecha os clientes Redis (e2e)', () => {
  let app: INestApplication;
  let cacheClient: NodeRedisClient | undefined;
  let throttlerRedis: Redis | undefined;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FirebaseAdminService)
      .useValue({ verifyIdToken: jest.fn() })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { server: false });
    await app.init();

    cacheClient = (
      app.get<Cache>(CACHE_MANAGER).stores[0] as unknown as {
        _store?: { _cache?: { client?: NodeRedisClient } };
      }
    )._store?._cache?.client;
    throttlerRedis = (app.get(ThrottlerStorage) as unknown as { redis?: Redis }).redis;
  });

  afterAll(async () => {
    // Rede de segurança caso a asserção falhe (não deixa o Jest pendurado)
    if (throttlerRedis && throttlerRedis.status !== 'end') throttlerRedis.disconnect();
    const leaked = cacheClient as unknown as { isOpen: boolean; disconnect(): Promise<void> };
    if (leaked?.isOpen) await leaked.disconnect().catch(() => undefined);
  });

  it('os dois clientes conectam e app.close() encerra ambos', async () => {
    // Uma rota qualquer passa pelo throttler global (conecta o ioredis lazy); 401 sem token
    await request(app.getHttpServer()).get('/v1/cards').expect(401);
    for (let i = 0; i < 50 && !cacheClient?.isReady; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(cacheClient?.isReady).toBe(true);
    expect(throttlerRedis?.status).toBe('ready');

    await app.close();

    expect(cacheClient?.isOpen).toBe(false);
    // ioredis: `quit()` resolve com o OK do servidor; o status vira `end` no evento de close do
    // socket, logo em seguida
    for (let i = 0; i < 50 && throttlerRedis?.status !== 'end'; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(throttlerRedis?.status).toBe('end');
  });
});
