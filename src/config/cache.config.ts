import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CacheOptionsFactory, CacheOptions } from '@nestjs/cache-manager';
// `redis` (node-redis v4) é a dependência do próprio cache-manager-redis-yet; o cliente é criado
// aqui, e não pelo `redisStore()`, para registrar o listener de erro antes de conectar.
import { createClient, type RedisClientType } from 'redis';
import { redisInsStore } from 'cache-manager-redis-yet';
import { KeyvAdapter } from 'cache-manager';
import Keyv from 'keyv';
import { CacheTTL } from '../common/cache-keys';
import { errorTag } from '../common/error-tag';
import { envReaderFrom, readRedisConnection, toNodeRedisOptions } from './redis-connection';

/** Teto do `quit()` no shutdown; depois disso, `disconnect()` (não segura o SIGTERM). */
export const CACHE_QUIT_TIMEOUT_MS = 2000;

/**
 * Cache (sessão/perfil) é **fail-open, inclusive no boot**: a API sobe sem Redis e o cache
 * degrada (sessão → Firebase, perfil → banco). Por isso:
 *  - o listener de `error` é registrado ANTES de conectar (sem ele, o primeiro erro do
 *    node-redis derruba o processo);
 *  - o `connect()` não é aguardado: com o Redis fora, o node-redis tenta reconectar para
 *    sempre e o `await` travaria o boot;
 *  - `disableOfflineQueue` faz os comandos falharem na hora enquanto não há conexão.
 */
@Injectable()
export class CacheConfig implements CacheOptionsFactory, OnApplicationShutdown {
  private readonly logger = new Logger(CacheConfig.name);
  private client?: RedisClientType;

  constructor(private readonly config: ConfigService) {}

  /**
   * Fecha o cliente no `app.close()`/SIGTERM (o `CacheModule` não fecha um cliente criado aqui).
   * Nunca lança nem trava — o shutdown segue para as outras conexões:
   *  - fechado (`!isOpen`) → nada (disconnect lançaria `ClientClosedError`);
   *  - aberto mas não pronto (Redis fora, reconectando) → `disconnect()` direto: nesse estado o
   *    `quit()` do node-redis 4.7 nunca resolve nem rejeita;
   *  - pronto → `quit()` (espera os comandos em voo) com teto de `CACHE_QUIT_TIMEOUT_MS`; falha
   *    ou estouro → log só com `errorTag` + `disconnect()`.
   */
  async onApplicationShutdown(): Promise<void> {
    const client = this.client;
    if (!client?.isOpen) return;
    if (!client.isReady) {
      await client.disconnect().catch(() => undefined);
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(Object.assign(new Error('quit timeout'), { code: 'QUIT_TIMEOUT' })),
        CACHE_QUIT_TIMEOUT_MS,
      );
    });
    try {
      await Promise.race([client.quit(), timeout]);
    } catch (err) {
      this.logger.warn(`Cache Redis quit failed on shutdown (timeout/erro): ${errorTag(err)}`);
      await client.disconnect().catch(() => undefined);
    } finally {
      clearTimeout(timer);
    }
  }

  async createCacheOptions(): Promise<CacheOptions> {
    const client = createClient({
      ...toNodeRedisOptions(readRedisConnection(envReaderFrom(this.config))),
      database: 1, // DB 1 — separado do BullMQ (DB 0) e do throttler (DB 2)
      // Sem Redis, comandos falham na hora (os callers já tratam erro de cache) em vez de
      // ficarem presos na fila offline até a reconexão.
      disableOfflineQueue: true,
    }) as RedisClientType;
    this.client = client;

    // Loga só a primeira falha de cada queda (o client tenta reconectar várias vezes por segundo).
    let down = false;
    // Só o errorTag (code/name): a mensagem do node-redis traz host/porta.
    client.on('error', (err: Error) => {
      if (down) return;
      down = true;
      this.logger.warn(`Cache Redis client error: ${errorTag(err)}`);
    });
    client.on('ready', () => {
      if (down) this.logger.log('Cache Redis client reconnected');
      down = false;
    });

    // Sem await: o boot não espera o Redis. Uma rejeição (ex.: configuração inválida) só é logada.
    client.connect().catch((err: unknown) => {
      this.logger.warn(`Cache Redis connect failed, running without cache: ${errorTag(err)}`);
    });

    const store = redisInsStore(client);

    return {
      stores: [new Keyv({ store: new KeyvAdapter(store) })],
      ttl: CacheTTL.USER_PROFILE,
    };
  }
}
