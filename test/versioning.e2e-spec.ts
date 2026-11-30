import { Controller, ExecutionContext, Get, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HealthCheckService, TypeOrmHealthIndicator } from '@nestjs/terminus';
import { ThrottlerModule, ThrottlerStorage } from '@nestjs/throttler';
import * as request from 'supertest';
import { configureApp } from '../src/app.setup';
import { AuthGuard } from '../src/auth/guards/auth.guard';
import { ErrorMessages } from '../src/common/constants/error-messages';
import { AppThrottlerGuard, ThrottlerStorageUnavailableError } from '../src/config';
import { FirebaseAdminService } from '../src/firebase/firebase-admin.service';
import { HealthController } from '../src/health/health.controller';
import { RedisHealthIndicator } from '../src/health/redis.health';
import { User } from '../src/users/entities/user.entity';
import { UsersController } from '../src/users/users.controller';
import { UsersService } from '../src/users/users.service';

@Controller('probe')
class ProbeController {
  @Get()
  get() {
    return { ok: true };
  }
}

/**
 * Versionamento por URI (C1) via `configureApp`, sem banco nem Redis: rotas de negócio em
 * `/v1/...`, `health` sem versão. O storage do throttler está "fora" para provar que a política
 * fail-closed por rota (`isFailClosedRoute`) continua valendo com o prefixo `/v1`.
 */
describe('Versionamento /v1 (e2e)', () => {
  let app: INestApplication;
  const user = { id: 'user-uuid-1', firebaseUid: 'fb-uid-1' } as User;
  const usersService = { deleteAccount: jest.fn() };

  const unavailableStorage: ThrottlerStorage = {
    increment: () => Promise.reject(new ThrottlerStorageUnavailableError(new Error('down'))),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'short', ttl: 1000, limit: 10 }],
          storage: unavailableStorage,
        }),
      ],
      controllers: [ProbeController, HealthController, UsersController],
      providers: [
        { provide: APP_GUARD, useClass: AppThrottlerGuard },
        { provide: HealthCheckService, useValue: { check: jest.fn() } },
        { provide: TypeOrmHealthIndicator, useValue: {} },
        { provide: RedisHealthIndicator, useValue: {} },
        { provide: UsersService, useValue: usersService },
        { provide: FirebaseAdminService, useValue: { verifyIdToken: jest.fn() } },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest<{ user: User }>().user = user;
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { server: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /v1/probe → 200 (fail-open com storage fora)', () => {
    return request(app.getHttpServer()).get('/v1/probe').expect(200, { ok: true });
  });

  it('GET /probe (sem versão) → 404', () => {
    return request(app.getHttpServer()).get('/probe').expect(404);
  });

  it('GET /health/live (sem versão) → 200', () => {
    return request(app.getHttpServer()).get('/health/live').expect(200, { status: 'ok' });
  });

  it('GET /v1/health/live → 404', () => {
    return request(app.getHttpServer()).get('/v1/health/live').expect(404);
  });

  it('DELETE /v1/users/me com storage do throttler fora → 503 (fail-closed)', async () => {
    const res = await request(app.getHttpServer())
      .delete('/v1/users/me')
      .set('Authorization', 'Bearer token')
      .send({ confirmation: 'EXCLUIR' })
      .expect(503);

    expect(res.body.message).toBe(ErrorMessages.RATE_LIMIT_UNAVAILABLE);
    expect(res.body.code).toBe('RATE_LIMIT_UNAVAILABLE');
    expect(usersService.deleteAccount).not.toHaveBeenCalled();
  });
});
