import {
  ExecutionContext,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { RECENT_AUTH_MAX_AGE_SECONDS, RecentAuthGuard } from './recent-auth.guard';
import { FirebaseAdminService } from '../../firebase/firebase-admin.service';
import { ErrorMessages } from '../../common/constants/error-messages';

const NOW_MS = Date.UTC(2026, 10, 29, 12, 0, 0);
const NOW_S = NOW_MS / 1000;

function contextFor(authorization: string | undefined, firebaseUid = 'uid-1'): ExecutionContext {
  const req = { headers: { authorization }, user: { firebaseUid } };
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}

describe('RecentAuthGuard', () => {
  let verifyIdToken: jest.Mock;
  let guard: RecentAuthGuard;

  const decodedWith = (authTime: number, uid = 'uid-1') => ({ uid, auth_time: authTime });

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW_MS);
    verifyIdToken = jest.fn();
    guard = new RecentAuthGuard({ verifyIdToken } as unknown as FirebaseAdminService);
  });

  afterEach(() => jest.useRealTimers());

  it('auth_time no limite (agora - 300s) passa e verifica o token com checkRevoked', async () => {
    expect(RECENT_AUTH_MAX_AGE_SECONDS).toBe(300);
    verifyIdToken.mockResolvedValue(decodedWith(NOW_S - 300));
    await expect(guard.canActivate(contextFor('Bearer tok'))).resolves.toBe(true);
    expect(verifyIdToken).toHaveBeenCalledWith('tok', true);
  });

  it('auth_time com 301s → 401 REAUTH_REQUIRED', async () => {
    verifyIdToken.mockResolvedValue(decodedWith(NOW_S - 301));
    await expect(guard.canActivate(contextFor('Bearer tok'))).rejects.toThrow(
      new UnauthorizedException(ErrorMessages.REAUTH_REQUIRED),
    );
  });

  it.each([[undefined], [Number.NaN]])(
    'auth_time inválido (%p) → 401 REAUTH_REQUIRED (fail-closed)',
    async (authTime) => {
      verifyIdToken.mockResolvedValue({ uid: 'uid-1', auth_time: authTime });
      await expect(guard.canActivate(contextFor('Bearer tok'))).rejects.toThrow(
        new UnauthorizedException(ErrorMessages.REAUTH_REQUIRED),
      );
    },
  );

  it('uid divergente do usuário autenticado → 401 REAUTH_REQUIRED', async () => {
    verifyIdToken.mockResolvedValue(decodedWith(NOW_S, 'outro-uid'));
    await expect(guard.canActivate(contextFor('Bearer tok'))).rejects.toThrow(
      new UnauthorizedException(ErrorMessages.REAUTH_REQUIRED),
    );
  });

  it('token revogado → 401 INVALID_TOKEN', async () => {
    verifyIdToken.mockRejectedValue({ code: 'auth/id-token-revoked' });
    await expect(guard.canActivate(contextFor('Bearer tok'))).rejects.toThrow(
      new UnauthorizedException(ErrorMessages.INVALID_TOKEN),
    );
  });

  it('erro transitório do Firebase → 503 AUTH_PROVIDER_UNAVAILABLE', async () => {
    verifyIdToken.mockRejectedValue({ code: 'app/network-error' });
    await expect(guard.canActivate(contextFor('Bearer tok'))).rejects.toThrow(
      new ServiceUnavailableException(ErrorMessages.AUTH_PROVIDER_UNAVAILABLE),
    );
  });

  it('sem Bearer → 401 MISSING_TOKEN sem chamar o Firebase', async () => {
    await expect(guard.canActivate(contextFor(undefined))).rejects.toThrow(
      new UnauthorizedException(ErrorMessages.MISSING_TOKEN),
    );
    expect(verifyIdToken).not.toHaveBeenCalled();
  });
});
