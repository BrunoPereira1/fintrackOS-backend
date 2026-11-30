import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import type * as admin from 'firebase-admin';
import { FirebaseAdminService } from '../../firebase/firebase-admin.service';
import { User } from '../../users/entities/user.entity';
import { ErrorMessages } from '../../common/constants/error-messages';
import { isFirebaseAdminTransientError } from '../../common/constants/firebase-errors';
import { errorTag } from '../../common/error-tag';

/** Idade máxima do login (auth_time) para ações sensíveis, como excluir a conta. */
export const RECENT_AUTH_MAX_AGE_SECONDS = 300;

/**
 * Exige reautenticação recente. Roda DEPOIS do AuthGuard (usa req.user).
 * Sempre revalida o token no Firebase (checkRevoked), ignorando o cache de sessão.
 */
@Injectable()
export class RecentAuthGuard implements CanActivate {
  private readonly logger = new Logger(RecentAuthGuard.name);

  constructor(private readonly firebaseAdmin: FirebaseAdminService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { user: User }>();
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException(ErrorMessages.MISSING_TOKEN);
    }
    const token = authHeader.slice(7);

    let decoded: admin.auth.DecodedIdToken;
    try {
      decoded = await this.firebaseAdmin.verifyIdToken(token, true);
    } catch (err) {
      const tag = errorTag(err);
      if (isFirebaseAdminTransientError(err)) {
        this.logger.warn(`Firebase unavailable during recent-auth check: ${tag}`);
        throw new ServiceUnavailableException(ErrorMessages.AUTH_PROVIDER_UNAVAILABLE);
      }
      this.logger.warn(`Recent-auth token validation failed: ${tag}`);
      throw new UnauthorizedException(ErrorMessages.INVALID_TOKEN);
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (
      decoded.uid !== req.user.firebaseUid ||
      !Number.isFinite(decoded.auth_time) ||
      nowSeconds - decoded.auth_time > RECENT_AUTH_MAX_AGE_SECONDS
    ) {
      throw new UnauthorizedException(ErrorMessages.REAUTH_REQUIRED);
    }
    return true;
  }
}
