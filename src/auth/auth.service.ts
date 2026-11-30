import {
  Injectable,
  ConflictException,
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type * as admin from 'firebase-admin';
import { FirebaseAdminService } from '../firebase/firebase-admin.service';
import { USER_DOCUMENT_UNIQUE_INDEX, UsersService } from '../users/users.service';
import { TokenCacheService } from './token-cache.service';
import { RegisterDto } from './dto/register.dto';
import { User } from '../users/entities/user.entity';
import { normalizeDocument } from '../common/validators/document.validator';
import { FirebaseAdminError } from '../common/constants/firebase-errors';
import { ErrorMessages } from '../common/constants/error-messages';
import { isUniqueViolation } from '../common/db-errors';
import { errorTag } from '../common/error-tag';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly tokenCache: TokenCacheService,
    private readonly firebaseAdmin: FirebaseAdminService,
  ) {}

  // ── Registro com email e senha ────────────────────────────────────────────

  async register(dto: RegisterDto): Promise<User> {
    const document = normalizeDocument(dto.documentType, dto.document);

    // Checa o documento ANTES de criar a conta no Firebase, para não deixar conta órfã
    await this.usersService.assertDocumentAvailable(document);

    let firebaseUser: admin.auth.UserRecord;

    try {
      firebaseUser = await this.firebaseAdmin.createUser({
        email: dto.email,
        password: dto.password,
        displayName: dto.displayName,
        emailVerified: false,
      });
    } catch (err) {
      const code = (err as admin.FirebaseError).code;

      if (code === FirebaseAdminError.EMAIL_ALREADY_EXISTS) {
        throw new ConflictException(ErrorMessages.EMAIL_ALREADY_REGISTERED);
      }
      if (code === FirebaseAdminError.INVALID_PASSWORD) {
        throw new BadRequestException(ErrorMessages.INVALID_PASSWORD_POLICY);
      }

      // Código não mapeado (rede, erro interno, cota): nunca 500 cru com detalhe do provedor.
      // Loga só o código/nome — a mensagem do SDK pode trazer o e-mail informado.
      this.logger.error(`Firebase user creation failed: ${errorTag(err)}`);
      throw new ServiceUnavailableException(ErrorMessages.AUTH_PROVIDER_UNAVAILABLE);
    }

    try {
      return await this.usersService.findOrCreate({
        firebaseUid: firebaseUser.uid,
        email: firebaseUser.email ?? dto.email,
        displayName: dto.displayName,
        authProvider: 'password',
        documentType: dto.documentType,
        document,
      });
    } catch (err) {
      if (!isUniqueViolation(err, USER_DOCUMENT_UNIQUE_INDEX)) throw err;

      // Corrida entre a checagem e o insert: desfaz a conta do Firebase recém-criada
      // (best-effort) e responde com a mesma BadRequest genérica, nunca 500.
      await this.firebaseAdmin
        .deleteUser(firebaseUser.uid)
        .catch((delErr: unknown) =>
          this.logger.error(
            `Failed to roll back Firebase user ${firebaseUser.uid}: ${errorTag(delErr)}`,
          ),
        );
      throw new BadRequestException(ErrorMessages.DOCUMENT_UNAVAILABLE);
    }
  }

  // ── Logout ────────────────────────────────────────────────────────────────

  /**
   * Revoga os refresh tokens no Firebase (com `checkRevoked`, os ID tokens já emitidos também
   * passam a ser rejeitados) e derruba todas as sessões/perfil em cache do usuário.
   */
  async logout(firebaseUid: string): Promise<void> {
    try {
      await this.firebaseAdmin.revokeRefreshTokens(firebaseUid);
    } catch (err) {
      this.logger.error(`Firebase revokeRefreshTokens failed: ${errorTag(err)}`);
      // Mesmo sem revogar no Firebase, derruba o cache local antes de falhar
      await this.tokenCache.invalidateAllSessions(firebaseUid);
      throw new ServiceUnavailableException(ErrorMessages.LOGOUT_FAILED);
    }

    await this.tokenCache.invalidateAllSessions(firebaseUid);
  }
}
