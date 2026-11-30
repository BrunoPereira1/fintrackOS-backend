import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_QUIT_TIMEOUT_MS, CacheConfig } from './cache.config';

const calls: string[] = [];
const mockClient: {
  on: jest.Mock;
  connect: jest.Mock;
  quit: jest.Mock;
  disconnect: jest.Mock;
  isOpen: boolean;
  isReady: boolean;
} = {
  on: jest.fn((event: string): void => {
    calls.push(`on:${event}`);
  }),
  connect: jest.fn(),
  quit: jest.fn(),
  disconnect: jest.fn(),
  isOpen: true,
  isReady: true,
};
const createClient = jest.fn((_opts: unknown) => mockClient);

jest.mock('redis', () => ({ createClient: (opts: unknown) => createClient(opts) }));
jest.mock('cache-manager-redis-yet', () => ({
  redisInsStore: jest.fn(() => ({ client: mockClient })),
}));

const config = (env: Record<string, string>) =>
  ({ get: (key: string) => env[key] }) as unknown as ConfigService;

const emit = (event: string, ...args: unknown[]) => {
  const call = (mockClient.on.mock.calls as [string, (...a: unknown[]) => void][]).find(
    ([name]) => name === event,
  );
  if (!call) throw new Error(`no listener for ${event}`);
  call[1](...args);
};

describe('CacheConfig', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    calls.length = 0;
    mockClient.connect.mockImplementation(() => {
      calls.push('connect');
      return Promise.resolve();
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  it('cria o cliente no DB 1, sem fila offline e com a senha do helper de conexão', async () => {
    await new CacheConfig(config({ REDIS_PASSWORD: 'pw' })).createCacheOptions();

    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({
        database: 1,
        disableOfflineQueue: true,
        password: 'pw',
        socket: expect.objectContaining({ host: 'localhost', port: 6379 }),
      }),
    );
  });

  it('registra o listener de error ANTES de conectar', async () => {
    await new CacheConfig(config({})).createCacheOptions();
    expect(calls.indexOf('on:error')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('on:error')).toBeLessThan(calls.indexOf('connect'));
  });

  it('fail-open no boot: Redis fora não impede a API de subir', async () => {
    // node-redis tenta reconectar para sempre: o connect nunca resolve com o Redis fora
    mockClient.connect.mockImplementation(() => new Promise(() => undefined));
    await expect(new CacheConfig(config({})).createCacheOptions()).resolves.toEqual(
      expect.objectContaining({ stores: expect.any(Array) }),
    );
  });

  const refused = () =>
    Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:6379'), { code: 'ECONNREFUSED' });
  const warnLog = () => JSON.stringify((Logger.prototype.warn as jest.Mock).mock.calls);

  it('fail-open no boot: connect rejeitado é capturado e logado só com errorTag', async () => {
    mockClient.connect.mockRejectedValue(refused());
    await expect(new CacheConfig(config({})).createCacheOptions()).resolves.toBeDefined();
    await new Promise(process.nextTick);
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
    expect(warnLog()).not.toContain('10.0.0.5');
  });

  it('loga só a primeira falha de cada queda, só com errorTag (sem err.message)', async () => {
    await new CacheConfig(config({})).createCacheOptions();

    emit('error', refused());
    emit('error', refused());
    expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
    expect(warnLog()).not.toContain('10.0.0.5');

    emit('ready');
    expect(Logger.prototype.log).toHaveBeenCalledTimes(1);
  });

  describe('onApplicationShutdown (F15)', () => {
    beforeEach(() => {
      mockClient.isOpen = true;
      mockClient.isReady = true;
      mockClient.quit.mockResolvedValue('OK');
      mockClient.disconnect.mockResolvedValue(undefined);
    });

    afterEach(() => jest.useRealTimers());

    it('aberto mas não pronto (Redis fora, reconectando) → disconnect() direto, sem quit()', async () => {
      // node-redis 4.7: nesse estado o quit() nunca resolve nem rejeita (travaria o shutdown)
      mockClient.isReady = false;
      mockClient.quit.mockReturnValue(new Promise(() => undefined));
      const cfg = new CacheConfig(config({}));
      await cfg.createCacheOptions();

      await expect(cfg.onApplicationShutdown()).resolves.toBeUndefined();

      expect(mockClient.quit).not.toHaveBeenCalled();
      expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
    });

    it('quit() que nunca termina → desiste após CACHE_QUIT_TIMEOUT_MS e chama disconnect()', async () => {
      jest.useFakeTimers();
      mockClient.quit.mockReturnValue(new Promise(() => undefined));
      const cfg = new CacheConfig(config({}));
      await cfg.createCacheOptions();

      let done = false;
      const shutdown = cfg.onApplicationShutdown().then(() => {
        done = true;
      });
      await jest.advanceTimersByTimeAsync(CACHE_QUIT_TIMEOUT_MS - 1);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await shutdown;

      expect(done).toBe(true);
      expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('QUIT_TIMEOUT'));
    });

    it('quit() rápido não deixa timer pendurado', async () => {
      jest.useFakeTimers();
      const cfg = new CacheConfig(config({}));
      await cfg.createCacheOptions();

      await cfg.onApplicationShutdown();

      expect(jest.getTimerCount()).toBe(0);
    });

    it('fecha o cliente node-redis com quit()', async () => {
      const cfg = new CacheConfig(config({}));
      await cfg.createCacheOptions();

      await cfg.onApplicationShutdown();

      expect(mockClient.quit).toHaveBeenCalledTimes(1);
      expect(mockClient.disconnect).not.toHaveBeenCalled();
    });

    it('quit() falha (Redis fora) → disconnect() e log só com errorTag, sem lançar', async () => {
      mockClient.quit.mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:6379'), { code: 'ECONNREFUSED' }),
      );
      const cfg = new CacheConfig(config({}));
      await cfg.createCacheOptions();

      await expect(cfg.onApplicationShutdown()).resolves.toBeUndefined();

      expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
      expect(JSON.stringify((Logger.prototype.warn as jest.Mock).mock.calls)).not.toContain(
        '10.0.0.5',
      );
    });

    it('cliente já fechado (isOpen false) → nada a fazer (disconnect lançaria ClientClosedError)', async () => {
      mockClient.isOpen = false;
      const cfg = new CacheConfig(config({}));
      await cfg.createCacheOptions();

      await cfg.onApplicationShutdown();

      expect(mockClient.quit).not.toHaveBeenCalled();
      expect(mockClient.disconnect).not.toHaveBeenCalled();
    });

    it('cliente nunca criado → nada a fazer', async () => {
      await expect(new CacheConfig(config({})).onApplicationShutdown()).resolves.toBeUndefined();
      expect(mockClient.quit).not.toHaveBeenCalled();
    });
  });
});
