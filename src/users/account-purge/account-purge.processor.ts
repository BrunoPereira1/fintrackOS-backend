import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { UsersService } from '../users.service';
import { errorTag } from '../../common/error-tag';
import { ACCOUNT_PURGE_QUEUE, AccountPurgePayload } from './account-purge.constants';

/** Conclui a exclusão de conta que não terminou na requisição (D38). */
@Processor(ACCOUNT_PURGE_QUEUE, { concurrency: 2 })
export class AccountPurgeProcessor extends WorkerHost {
  private readonly logger = new Logger(AccountPurgeProcessor.name);
  private redisDown = false;

  constructor(private readonly usersService: UsersService) {
    super();
  }

  /**
   * Erros sobem para o BullMQ re-tentar (backoff exponencial do job), mas **sanitizados**: o
   * `failedReason` fica guardado no Redis (falha retida 30 dias) e a mensagem original do
   * Firebase pode conter e-mail/PII — só o código (ou nome) do erro sai daqui.
   */
  async process(job: Job<AccountPurgePayload>): Promise<void> {
    try {
      await this.usersService.purgeAccount(job.data);
    } catch (err) {
      const tag = errorTag(err);
      throw Object.assign(new Error(tag), { code: tag });
    }
  }

  /**
   * Sem listener, um `error` do Worker (Redis fora) derruba o processo. Uma queda gera um
   * `error` por tentativa de reconexão: loga só a primeira, só com o código.
   */
  @OnWorkerEvent('error')
  onError(err: Error): void {
    if (!this.redisDown) {
      this.logger.warn(`Account purge worker unavailable: ${errorTag(err)}`);
    }
    this.redisDown = true;
  }

  @OnWorkerEvent('ready')
  onReady(): void {
    if (this.redisDown) this.logger.log('Account purge worker reconnected');
    this.redisDown = false;
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<AccountPurgePayload> | undefined, err: Error): void {
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    const tag = errorTag(err);
    this.logger.error(
      `Account purge exhausted retries: userId=${job.data.userId} firebaseUid=${job.data.firebaseUid} attempts=${job.attemptsMade} error=${tag}`,
    );
  }
}
