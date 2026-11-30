import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  ACCOUNT_PURGE_QUEUE,
  AccountPurgePayload,
  accountPurgeJobId,
} from './account-purge.constants';
import { errorTag } from '../../common/error-tag';
import { withTimeout } from '../../common/with-timeout';

const PURGE_DELAY_MS = 120_000;

/** Prazo de cada operação do produtor no Redis (o BullMQ não tem timeout próprio). */
export const ACCOUNT_PURGE_QUEUE_TIMEOUT_MS = 5000;

/** 10 tentativas, exponencial de 180 s: 180 s × (2^9 − 1) ≈ 25,5 h — "~1 dia" (D38). */
const PURGE_ATTEMPTS = 10;
const PURGE_BACKOFF_MS = 180_000;

/** Falha esgotada fica 30 dias no Redis (só IDs) para reconciliação via log de erro (D37). */
const FAILED_JOB_RETENTION_SECONDS = 30 * 24 * 3600;

const queueTimeoutError = (): Error =>
  Object.assign(new Error('Account purge queue operation timed out'), {
    name: 'QueueTimeoutError',
  });

@Injectable()
export class AccountPurgeQueue {
  private readonly logger = new Logger(AccountPurgeQueue.name);
  /** Uma queda do Redis gera um `error` por tentativa de reconexão: loga só a primeira. */
  private redisDown = false;

  constructor(@InjectQueue(ACCOUNT_PURGE_QUEUE) private readonly queue: Queue) {
    // Sem listener, um `error` emitido pela Queue (Redis fora) derruba o processo.
    this.queue.on('error', (err: Error) => {
      if (!this.redisDown) {
        this.logger.warn(`Account purge queue unavailable: ${errorTag(err)}`);
      }
      this.redisDown = true;
    });
  }

  /**
   * Agenda o job de segurança. Lança se o Redis falhar ou passar de 5 s (o service converte em
   * 503). O BullMQ ignora `add` com o `jobId` de um job existente: um job anterior retido como
   * `failed` é removido antes, senão a nova exclusão nunca seria agendada; em qualquer outro
   * estado o job já cobre a exclusão e o `add` vira no-op.
   */
  async schedule(payload: AccountPurgePayload): Promise<void> {
    const jobId = accountPurgeJobId(payload.userId);

    const existing = await this.bounded(this.queue.getJob(jobId));
    if (existing && (await this.bounded(existing.getState())) === 'failed') {
      await this.bounded(existing.remove());
    }

    await this.bounded(
      this.queue.add('purge', payload, {
        jobId,
        delay: PURGE_DELAY_MS,
        attempts: PURGE_ATTEMPTS,
        backoff: { type: 'exponential', delay: PURGE_BACKOFF_MS },
        removeOnComplete: true,
        removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
      }),
    );
    this.redisDown = false;
  }

  private bounded<T>(work: Promise<T>): Promise<T> {
    return withTimeout(work, ACCOUNT_PURGE_QUEUE_TIMEOUT_MS, queueTimeoutError);
  }
}
