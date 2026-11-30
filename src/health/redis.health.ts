import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HealthCheckError, HealthIndicator, HealthIndicatorResult } from '@nestjs/terminus';
import Redis from 'ioredis';
import { envReaderFrom, readRedisConnection, toIoRedisOptions } from '../config/redis-connection';
import { errorTag } from '../common/error-tag';

@Injectable()
export class RedisHealthIndicator extends HealthIndicator implements OnModuleDestroy {
  private readonly logger = new Logger(RedisHealthIndicator.name);
  private readonly client: Redis;

  constructor(config: ConfigService) {
    super();
    this.client = new Redis({
      ...toIoRedisOptions(readRedisConnection(envReaderFrom(config))),
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      // Redis conectado mas travado: o PING falha em 1 s em vez de segurar o /health.
      commandTimeout: 1000,
    });

    // Sem listener, o ioredis emite "Unhandled error event" a cada tentativa de reconexão.
    // Loga só a primeira falha de cada queda; o detalhe por requisição sai em isHealthy.
    let down = false;
    // Só o errorTag (code/name): a mensagem do ioredis traz host/porta/erro de auth.
    this.client.on('error', (err: Error) => {
      if (!down) this.logger.warn(`Redis unavailable for health check: ${errorTag(err)}`);
      down = true;
    });
    this.client.on('ready', () => {
      if (down) this.logger.log('Redis reconnected for health check');
      down = false;
    });
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    try {
      if (this.client.status === 'wait') await this.client.connect();
      const pong = await this.client.ping();
      if (pong !== 'PONG') throw new Error(`unexpected PING reply: ${pong}`);
      return this.getStatus(key, true);
    } catch (error) {
      // O endpoint é público (resposta sem detalhe) e o log leva só o errorTag — nunca a
      // mensagem do driver (host, porta, erro de auth).
      this.logger.error(`Redis health check failed: ${errorTag(error)}`);
      throw new HealthCheckError(
        'Redis check failed',
        this.getStatus(key, false, { message: 'unavailable' }),
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status !== 'end') this.client.disconnect();
  }
}
