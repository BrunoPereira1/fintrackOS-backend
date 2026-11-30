import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { AccountPurgeProcessor } from './account-purge.processor';
import { AccountPurgePayload } from './account-purge.constants';
import { UsersService } from '../users.service';

/** Chave usada por `@OnWorkerEvent` (`ON_WORKER_EVENT_METADATA`, não exportada pelo pacote). */
const WORKER_EVENT_METADATA = 'bullmq:worker_events_metadata';

const payload: AccountPurgePayload = { userId: 'user-uuid-1', firebaseUid: 'fb-uid-1' };

const mockJob = (overrides: Partial<Job<AccountPurgePayload>> = {}): Job<AccountPurgePayload> =>
  ({
    id: 'account-purge-user-uuid-1',
    data: payload,
    attemptsMade: 1,
    opts: { attempts: 10 },
    ...overrides,
  }) as Job<AccountPurgePayload>;

describe('AccountPurgeProcessor', () => {
  let processor: AccountPurgeProcessor;
  let users: { purgeAccount: jest.Mock };
  let errorSpy: jest.SpyInstance;

  beforeEach(async () => {
    users = { purgeAccount: jest.fn().mockResolvedValue(undefined) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [AccountPurgeProcessor, { provide: UsersService, useValue: users }],
    }).compile();
    processor = module.get(AccountPurgeProcessor);
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => errorSpy.mockRestore());

  describe('process', () => {
    it('chama purgeAccount com o payload do job', async () => {
      await expect(processor.process(mockJob())).resolves.toBeUndefined();
      expect(users.purgeAccount).toHaveBeenCalledWith(payload);
    });

    it('lança erro sanitizado (só código) para o BullMQ re-tentar, sem a mensagem original', async () => {
      const err = Object.assign(new Error('user test@example.com not allowed'), {
        code: 'app/network-error',
      });
      users.purgeAccount.mockRejectedValue(err);

      const thrown = await processor.process(mockJob()).catch((e: unknown) => e);
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe('app/network-error');
      expect((thrown as Error).message).not.toContain('test@example.com');
    });

    it('erro sem código → lança só com o nome', async () => {
      users.purgeAccount.mockRejectedValue(new TypeError('secret test@example.com'));

      const thrown = await processor.process(mockJob()).catch((e: unknown) => e);
      expect((thrown as Error).message).toBe('TypeError');
    });
  });

  describe('onFailed', () => {
    const err = Object.assign(new Error('secret test@example.com'), { code: 'app/internal-error' });

    it('não loga erro enquanto ainda há tentativas', () => {
      processor.onFailed(mockJob({ attemptsMade: 3 }), err);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('tentativas esgotadas → logger.error só com IDs', () => {
      processor.onFailed(mockJob({ attemptsMade: 10 }), err);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(errorSpy.mock.calls);
      expect(logged).toContain('user-uuid-1');
      expect(logged).toContain('fb-uid-1');
      expect(logged).not.toContain('test@example.com');
    });

    it('sem attempts configurado, 1 tentativa já esgota', () => {
      processor.onFailed(mockJob({ attemptsMade: 1, opts: {} }), err);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    });

    it('job indefinido → não lança', () => {
      expect(() => processor.onFailed(undefined, err)).not.toThrow();
    });
  });

  describe('eventos de conexão do Worker (Redis fora não derruba o processo)', () => {
    let warnSpy: jest.SpyInstance;
    let logSpy: jest.SpyInstance;
    const redisErr = () =>
      Object.assign(new Error('secret test@example.com'), { code: 'ECONNREFUSED' });

    beforeEach(() => {
      warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    });

    afterEach(() => {
      warnSpy.mockRestore();
      logSpy.mockRestore();
    });

    it("onError e onReady estão registrados com @OnWorkerEvent('error'/'ready')", () => {
      expect(
        Reflect.getMetadata(WORKER_EVENT_METADATA, AccountPurgeProcessor.prototype.onError),
      ).toEqual({ eventName: 'error' });
      expect(
        Reflect.getMetadata(WORKER_EVENT_METADATA, AccountPurgeProcessor.prototype.onReady),
      ).toEqual({ eventName: 'ready' });
    });

    it('loga só a 1ª falha de cada queda, só com o código', () => {
      processor.onError(redisErr());
      processor.onError(redisErr());

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(warnSpy.mock.calls);
      expect(logged).toContain('ECONNREFUSED');
      expect(logged).not.toContain('test@example.com');
    });

    it('ready após a queda reseta: a próxima queda volta a ser logada', () => {
      processor.onError(redisErr());
      processor.onReady();
      processor.onError(redisErr());

      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(logSpy).toHaveBeenCalledTimes(1);
    });

    it('ready sem queda anterior não loga', () => {
      processor.onReady();
      expect(logSpy).not.toHaveBeenCalled();
    });
  });
});
