import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { TokenCacheService } from '../auth/token-cache.service';
import { DocumentType } from './enums/document-type.enum';
import { normalizeDocument } from '../common/validators/document.validator';
import { ErrorMessages } from '../common/constants/error-messages';
import { isTransactionConflict, isUniqueViolation } from '../common/db-errors';
import { isFirebaseAdminTransientError } from '../common/constants/firebase-errors';
import { errorTag } from '../common/error-tag';
import { FirebaseAdminService } from '../firebase/firebase-admin.service';
import { AccountPurgeQueue } from './account-purge/account-purge.queue';
import { AccountPurgePayload } from './account-purge/account-purge.constants';

export const USER_DOCUMENT_UNIQUE_INDEX = 'UQ_users_document';
export const USER_FIREBASE_UID_UNIQUE_INDEX = 'UQ_users_firebase_uid';

/** `deleted` → tudo apagado agora (204); `pending` → o job de purga conclui (202). */
export type AccountDeletionResult = 'deleted' | 'pending';

/** Retentativas do DELETE por id em deadlock/serialização (40P01/40001), além da 1ª tentativa. */
const DELETE_CONFLICT_RETRIES = 2;

/** Prazo do DELETE em cascata da conta (SET LOCAL: vale só para a transação). */
const CASCADE_STATEMENT_TIMEOUT_MS = 120_000;

interface FindOrCreateInput {
  firebaseUid: string;
  email: string;
  displayName?: string;
  authProvider?: string;
  documentType?: DocumentType;
  document?: string;
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    private readonly tokenCache: TokenCacheService,
    private readonly firebaseAdmin: FirebaseAdminService,
    private readonly purgeQueue: AccountPurgeQueue,
  ) {}

  async findOrCreate(input: FindOrCreateInput): Promise<User> {
    const existing = await this.usersRepo.findOne({
      where: { firebaseUid: input.firebaseUid },
    });

    if (existing) return existing;

    this.logger.log(`Creating new user for firebaseUid ${input.firebaseUid}`);
    const user = this.usersRepo.create({
      firebaseUid: input.firebaseUid,
      email: input.email,
      displayName: input.displayName ?? '',
      authProvider: input.authProvider ?? 'password',
      documentType: input.documentType ?? null,
      document:
        input.documentType && input.document
          ? normalizeDocument(input.documentType, input.document)
          : null,
    });

    try {
      return await this.usersRepo.save(user);
    } catch (err) {
      // Duas primeiras requisições do mesmo uid em paralelo: a outra já criou o usuário.
      if (!isUniqueViolation(err, USER_FIREBASE_UID_UNIQUE_INDEX)) throw err;
      const created = await this.usersRepo.findOne({ where: { firebaseUid: input.firebaseUid } });
      if (!created) throw err;
      return created;
    }
  }

  async findById(id: string): Promise<User> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) throw new NotFoundException(ErrorMessages.NOT_FOUND.USER);
    return user;
  }

  async findByFirebaseUid(firebaseUid: string): Promise<User | null> {
    return this.usersRepo.findOne({ where: { firebaseUid } });
  }

  /**
   * Garante que nenhum outro usuário usa o documento (já normalizado). Lança sempre a mesma
   * BadRequest genérica, para que o endpoint não sirva de oráculo de CPF/CNPJ cadastrados
   * (antes: duplicado → 500 do índice único, livre → 200).
   */
  async assertDocumentAvailable(document: string, excludeUserId?: string): Promise<void> {
    const taken = await this.usersRepo.exists({
      where: excludeUserId ? { document, id: Not(excludeUserId) } : { document },
    });
    if (taken) throw new BadRequestException(ErrorMessages.DOCUMENT_UNAVAILABLE);
  }

  /**
   * Grava só o patch com `UPDATE ... WHERE id` — **nunca** `save`, que faria INSERT se a linha
   * tiver sumido (conta excluída com sessão residual em cache) e recriaria a conta. Usuário
   * ausente ou 0 linhas afetadas → 401 (D39).
   */
  async updateProfile(id: string, dto: UpdateProfileDto): Promise<User> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) throw new UnauthorizedException(ErrorMessages.INVALID_TOKEN);

    const { document, documentType, ...rest } = dto;
    const patch: Partial<User> = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined),
    );

    if (documentType) patch.documentType = documentType;
    const effectiveType = documentType ?? user.documentType;
    if (document && effectiveType) {
      patch.document = normalizeDocument(effectiveType, document);
      await this.assertDocumentAvailable(patch.document, user.id);
    }

    if (Object.keys(patch).length > 0) {
      let affected: number | undefined;
      try {
        ({ affected } = await this.usersRepo.update({ id }, patch));
      } catch (err) {
        // Corrida entre a checagem acima e o UPDATE: mesma resposta genérica, nunca 500
        if (isUniqueViolation(err, USER_DOCUMENT_UNIQUE_INDEX)) {
          throw new BadRequestException(ErrorMessages.DOCUMENT_UNAVAILABLE);
        }
        throw err;
      }
      if (!affected) throw new UnauthorizedException(ErrorMessages.INVALID_TOKEN);
    }

    const updated = await this.usersRepo.findOne({ where: { id } });
    if (!updated) throw new UnauthorizedException(ErrorMessages.INVALID_TOKEN);

    // Derruba perfil e TODAS as sessões em cache do usuário: nenhuma requisição continua
    // vendo o perfil/plano antigo. Não lança — falhas de cache são logadas no serviço.
    await this.tokenCache.invalidateAllSessions(user.firebaseUid);

    return updated;
  }

  /**
   * Exclusão da conta (D35–D38, spec 2026-11-29 §4). Falha ao agendar o job → 503 e nada muda.
   * Falha na desativação no provedor → 503, mas o job continua agendado e conclui a exclusão.
   * Depois da desativação a conta **nunca** é reativada: falha na purga → `pending` e o job
   * agendado conclui.
   */
  async deleteAccount(user: Pick<User, 'id' | 'firebaseUid'>): Promise<AccountDeletionResult> {
    const payload: AccountPurgePayload = { userId: user.id, firebaseUid: user.firebaseUid };

    try {
      await this.purgeQueue.schedule(payload);
    } catch (err) {
      this.logger.warn(
        `Account deletion aborted (purge not scheduled): userId=${user.id} error=${errorTag(err)}`,
      );
      throw new ServiceUnavailableException(ErrorMessages.AUTH_PROVIDER_UNAVAILABLE);
    }

    try {
      await this.firebaseAdmin.disableAndRevoke(user.firebaseUid);
    } catch (err) {
      // D38: NÃO cancela o job. A falha pode ser parcial (desativou e a revogação falhou) ou
      // ambígua (timeout com a desativação aplicada); cancelar deixaria a conta desativada com
      // dados retidos para sempre. O job conclui a exclusão em ~2 min; repetir é seguro.
      const message = `Account deletion deferred to purge job (disable failed): userId=${user.id} firebaseUid=${user.firebaseUid} error=${errorTag(err)}`;
      if (isFirebaseAdminTransientError(err)) this.logger.warn(message);
      else this.logger.error(message);
      throw new ServiceUnavailableException(ErrorMessages.AUTH_PROVIDER_UNAVAILABLE);
    }

    // Daqui em diante nunca se reativa a conta nem se lança: o job conclui o que faltar.
    try {
      await this.purgeAfterDisable(payload);
    } catch (err) {
      this.logger.warn(
        `Account deletion pending (purge job will finish): userId=${user.id} firebaseUid=${user.firebaseUid} error=${errorTag(err)}`,
      );
      return 'pending';
    }

    // O job NÃO é cancelado: roda ~2 min depois como varredura final idempotente. Uma requisição
    // em voo (PATCH /users/me ou 1ª requisição de um token fora do cache, via findOrCreate) pode
    // reinserir a linha depois da limpeza final; o job a apaga.
    return 'deleted';
  }

  /**
   * Purga idempotente (job `account-purge`): desativa no provedor (`user-not-found` = ok) e apaga
   * tudo. Lança em falha para o BullMQ re-tentar.
   */
  async purgeAccount(payload: AccountPurgePayload): Promise<void> {
    await this.firebaseAdmin.disableAndRevoke(payload.firebaseUid);
    await this.purgeAfterDisable(payload);
  }

  private async purgeAfterDisable({ userId, firebaseUid }: AccountPurgePayload): Promise<void> {
    await this.tokenCache.invalidateAllSessions(firebaseUid);
    await this.deleteUserRowWithRetry(userId);
    await this.firebaseAdmin.deleteUser(firebaseUid);
    // Fecha a corrida de uma requisição que validou o token antes da desativação e recriou o
    // usuário depois do DELETE por id. 0 linhas = ok.
    await this.usersRepo.delete({ firebaseUid });
    await this.tokenCache.invalidateAllSessions(firebaseUid);
    this.logger.log(`Account deleted: userId=${userId} firebaseUid=${firebaseUid}`);
  }

  /**
   * `DELETE FROM users WHERE id` (a cascata do banco apaga o resto; 0 linhas = ok). O
   * `statement_timeout` padrão (DB_STATEMENT_TIMEOUT_MS) abortaria para sempre a cascata de
   * uma conta grande (57014 não é re-tentado): só nesta transação o prazo sobe para 120 s.
   */
  private async deleteUserRowWithRetry(userId: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.usersRepo.manager.transaction(async (em) => {
          await em.query(`SET LOCAL statement_timeout = ${CASCADE_STATEMENT_TIMEOUT_MS}`);
          await em.delete(User, { id: userId });
        });
        return;
      } catch (err) {
        if (!isTransactionConflict(err) || attempt >= DELETE_CONFLICT_RETRIES) throw err;
      }
    }
  }
}
