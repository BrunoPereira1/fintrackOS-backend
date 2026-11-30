import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ACCOUNT_PURGE_QUEUE_TIMEOUT_MS, AccountPurgeQueue } from './account-purge.queue';
import { ACCOUNT_PURGE_QUEUE, accountPurgeJobId } from './account-purge.constants';

const payload = { userId: 'user-uuid-1', firebaseUid: 'fb-uid-1' };

describe('AccountPurgeQueue', () => {
  let service: AccountPurgeQueue;
  let queue: { add: jest.Mock; getJob: jest.Mock; on: jest.Mock };
  let warnSpy: jest.SpyInstance;

  const mockJob = (state: string) => ({
    getState: jest.fn().mockResolvedValue(state),
    remove: jest.fn().mockResolvedValue(undefined),
  });

  const errorListener = (): ((err: Error) => void) => {
    const call = queue.on.mock.calls.find(([event]) => event === 'error');
    if (!call) throw new Error('listener de error não registrado');
    return call[1] as (err: Error) => void;
  };

  beforeEach(async () => {
    queue = {
      add: jest.fn().mockResolvedValue({ id: 'x' }),
      getJob: jest.fn().mockResolvedValue(undefined),
      on: jest.fn(),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AccountPurgeQueue,
        { provide: getQueueToken(ACCOUNT_PURGE_QUEUE), useValue: queue },
      ],
    }).compile();
    service = module.get(AccountPurgeQueue);
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
    jest.useRealTimers();
  });

  describe('accountPurgeJobId', () => {
    it('não contém ":" (BullMQ 5 rejeita)', () => {
      expect(accountPurgeJobId('abc')).toBe('account-purge-abc');
      expect(accountPurgeJobId('abc')).not.toContain(':');
    });
  });

  describe('schedule', () => {
    it('adiciona o job com as opções exatas (backoff 180 s ≈ 1 dia; falha retida 30 dias)', async () => {
      await service.schedule(payload);

      expect(queue.add).toHaveBeenCalledWith('purge', payload, {
        jobId: 'account-purge-user-uuid-1',
        delay: 120_000,
        attempts: 10,
        backoff: { type: 'exponential', delay: 180_000 },
        removeOnComplete: true,
        removeOnFail: { age: 30 * 24 * 3600 },
      });
    });

    it('lança se o enqueue falhar', async () => {
      queue.add.mockRejectedValue(new Error('redis down'));

      await expect(service.schedule(payload)).rejects.toThrow('redis down');
    });

    it('job anterior retido como failed → remove antes de adicionar (senão o add é ignorado)', async () => {
      const failed = mockJob('failed');
      queue.getJob.mockResolvedValue(failed);

      await service.schedule(payload);

      expect(queue.getJob).toHaveBeenCalledWith('account-purge-user-uuid-1');
      expect(failed.remove).toHaveBeenCalledTimes(1);
      expect(failed.remove.mock.invocationCallOrder[0]).toBeLessThan(
        queue.add.mock.invocationCallOrder[0],
      );
      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    it.each([['delayed'], ['waiting'], ['active']])(
      'job existente em %s → mantém (add vira no-op)',
      async (state) => {
        const existing = mockJob(state);
        queue.getJob.mockResolvedValue(existing);

        await service.schedule(payload);

        expect(existing.remove).not.toHaveBeenCalled();
        expect(queue.add).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['getJob', () => queue.getJob.mockReturnValue(new Promise(() => undefined))],
      ['add', () => queue.add.mockReturnValue(new Promise(() => undefined))],
      [
        'remove',
        () =>
          queue.getJob.mockResolvedValue({
            getState: jest.fn().mockResolvedValue('failed'),
            remove: jest.fn().mockReturnValue(new Promise(() => undefined)),
          }),
      ],
    ])('%s travado → rejeita após 5 s', async (_op, arrange) => {
      jest.useFakeTimers();
      arrange();

      const pending = service.schedule(payload);
      const assertion = expect(pending).rejects.toMatchObject({ name: 'QueueTimeoutError' });
      await jest.advanceTimersByTimeAsync(ACCOUNT_PURGE_QUEUE_TIMEOUT_MS);
      await assertion;
      expect(ACCOUNT_PURGE_QUEUE_TIMEOUT_MS).toBe(5000);
    });
  });

  describe('listener de error da Queue', () => {
    it('é registrado no construtor', () => {
      expect(queue.on).toHaveBeenCalledWith('error', expect.any(Function));
    });

    it('loga só a 1ª falha de cada queda, só com o código (nunca a mensagem)', () => {
      const onError = errorListener();
      const err = Object.assign(new Error('secret test@example.com'), { code: 'ECONNREFUSED' });

      onError(err);
      onError(err);

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(warnSpy.mock.calls);
      expect(logged).toContain('ECONNREFUSED');
      expect(logged).not.toContain('test@example.com');
    });

    it('um schedule bem-sucedido marca a recuperação: a próxima queda volta a ser logada', async () => {
      const onError = errorListener();
      onError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }));

      await service.schedule(payload);
      onError(Object.assign(new Error('x'), { code: 'ECONNRESET' }));

      expect(warnSpy).toHaveBeenCalledTimes(2);
    });
  });
});
