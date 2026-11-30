import * as admin from 'firebase-admin';
import { FirebaseAdminService, FIREBASE_ADMIN_TIMEOUT_MS } from './firebase-admin.service';
import { isFirebaseAdminTransientError } from '../common/constants/firebase-errors';

jest.mock('firebase-admin', () => ({ auth: jest.fn() }));
jest.mock('../config', () => ({ initializeFirebase: jest.fn() }));

const sdkError = (code: string) => Object.assign(new Error(`sdk: ${code}`), { code });

describe('FirebaseAdminService', () => {
  let service: FirebaseAdminService;
  let sdk: {
    verifyIdToken: jest.Mock;
    createUser: jest.Mock;
    revokeRefreshTokens: jest.Mock;
    updateUser: jest.Mock;
    deleteUser: jest.Mock;
  };

  beforeEach(() => {
    sdk = {
      verifyIdToken: jest.fn().mockResolvedValue({ uid: 'u1' }),
      createUser: jest.fn().mockResolvedValue({ uid: 'u1' }),
      revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
      updateUser: jest.fn().mockResolvedValue({ uid: 'u1' }),
      deleteUser: jest.fn().mockResolvedValue(undefined),
    };
    (admin.auth as unknown as jest.Mock).mockReturnValue(sdk);
    service = new FirebaseAdminService();
  });

  afterEach(() => jest.useRealTimers());

  it('verifyIdToken e createUser delegam ao SDK', async () => {
    await expect(service.verifyIdToken('tok', true)).resolves.toEqual({ uid: 'u1' });
    expect(sdk.verifyIdToken).toHaveBeenCalledWith('tok', true);
    await service.createUser({ email: 'a@b.c' });
    expect(sdk.createUser).toHaveBeenCalledWith({ email: 'a@b.c' });
  });

  it('repassa erros do SDK sem alterar', async () => {
    const err = sdkError('auth/id-token-expired');
    sdk.verifyIdToken.mockRejectedValue(err);
    await expect(service.verifyIdToken('tok', true)).rejects.toBe(err);
  });

  describe('deleteUser', () => {
    it('resolve quando o usuário já não existe', async () => {
      sdk.deleteUser.mockRejectedValue(sdkError('auth/user-not-found'));
      await expect(service.deleteUser('u1')).resolves.toBeUndefined();
    });

    it('repassa outros erros', async () => {
      const err = sdkError('auth/internal-error');
      sdk.deleteUser.mockRejectedValue(err);
      await expect(service.deleteUser('u1')).rejects.toBe(err);
    });
  });

  describe('disableAndRevoke', () => {
    it('desativa e depois revoga', async () => {
      await service.disableAndRevoke('u1');
      expect(sdk.updateUser).toHaveBeenCalledWith('u1', { disabled: true });
      expect(sdk.revokeRefreshTokens).toHaveBeenCalledWith('u1');
      expect(sdk.updateUser.mock.invocationCallOrder[0]).toBeLessThan(
        sdk.revokeRefreshTokens.mock.invocationCallOrder[0],
      );
    });

    it('user-not-found no updateUser = sucesso', async () => {
      sdk.updateUser.mockRejectedValue(sdkError('auth/user-not-found'));
      await expect(service.disableAndRevoke('u1')).resolves.toBeUndefined();
    });

    it('user-not-found no revoke = sucesso', async () => {
      sdk.revokeRefreshTokens.mockRejectedValue(sdkError('auth/user-not-found'));
      await expect(service.disableAndRevoke('u1')).resolves.toBeUndefined();
    });

    it('repassa outros erros', async () => {
      const err = sdkError('auth/internal-error');
      sdk.updateUser.mockRejectedValue(err);
      await expect(service.disableAndRevoke('u1')).rejects.toBe(err);
      expect(sdk.revokeRefreshTokens).not.toHaveBeenCalled();
    });
  });

  describe('timeout', () => {
    it('SDK que nunca resolve rejeita com app/network-timeout (transitório)', async () => {
      jest.useFakeTimers();
      sdk.deleteUser.mockReturnValue(new Promise(() => undefined));

      const result = service.deleteUser('u1').catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(FIREBASE_ADMIN_TIMEOUT_MS);
      const err = await result;

      expect((err as { code?: string }).code).toBe('app/network-timeout');
      expect(isFirebaseAdminTransientError(err)).toBe(true);
    });

    it('usa 5000 ms', () => {
      expect(FIREBASE_ADMIN_TIMEOUT_MS).toBe(5000);
    });
  });
});
