import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CacheConfig, CACHE_QUIT_TIMEOUT_MS } from './cache.config';

/**
 * node-redis **real** (sem mock) apontando para uma porta fechada: o cliente fica aberto, sem
 * ficar pronto, reconectando para sempre. Nesse estado o `quit()` do node-redis 4.7 nunca
 * termina — o shutdown precisa concluir mesmo assim (regressão do F15). Não precisa de Redis.
 */
describe('CacheConfig com node-redis real e Redis fora (shutdown)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('cliente aberto e não pronto → onApplicationShutdown termina rápido e fecha o cliente', async () => {
    const env: Record<string, string> = { REDIS_HOST: '127.0.0.1', REDIS_PORT: '1' };
    const cfg = new CacheConfig({ get: (k: string) => env[k] } as unknown as ConfigService);
    await cfg.createCacheOptions();
    const client = (cfg as unknown as { client: { isOpen: boolean; isReady: boolean } }).client;

    // espera a 1ª falha de conexão (ECONNREFUSED) para estar no estado "reconectando"
    for (let i = 0; i < 100 && !(Logger.prototype.warn as jest.Mock).mock.calls.length; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(client.isOpen).toBe(true);
    expect(client.isReady).toBe(false);

    const started = Date.now();
    await cfg.onApplicationShutdown();

    expect(Date.now() - started).toBeLessThan(CACHE_QUIT_TIMEOUT_MS);
    expect(client.isOpen).toBe(false);
  }, 10_000);
});
