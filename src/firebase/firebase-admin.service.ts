import { Injectable } from '@nestjs/common';
import * as admin from 'firebase-admin';
import { initializeFirebase } from '../config';
import { FirebaseAdminError } from '../common/constants/firebase-errors';
import { withTimeout } from '../common/with-timeout';

/** Prazo de cada chamada ao Firebase Admin (o SDK não expõe timeout próprio). */
export const FIREBASE_ADMIN_TIMEOUT_MS = 5000;

const isUserNotFound = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === FirebaseAdminError.USER_NOT_FOUND;

const firebaseTimeoutError = (): Error =>
  Object.assign(new Error('Firebase Admin call timed out'), {
    code: FirebaseAdminError.NETWORK_TIMEOUT,
  });

/** Rejeita com `{ code: 'app/network-timeout' }` (transitório) se `work` passar do prazo. */
function withFirebaseTimeout<T>(work: Promise<T>): Promise<T> {
  return withTimeout(work, FIREBASE_ADMIN_TIMEOUT_MS, firebaseTimeoutError);
}

/**
 * Único ponto de contato com o Firebase Admin SDK. Erros não tratados são repassados:
 * quem chama decide o mapeamento (401/503).
 */
@Injectable()
export class FirebaseAdminService {
  constructor() {
    initializeFirebase();
  }

  verifyIdToken(token: string, checkRevoked: boolean): Promise<admin.auth.DecodedIdToken> {
    return withFirebaseTimeout(admin.auth().verifyIdToken(token, checkRevoked));
  }

  createUser(props: admin.auth.CreateRequest): Promise<admin.auth.UserRecord> {
    return withFirebaseTimeout(admin.auth().createUser(props));
  }

  async revokeRefreshTokens(uid: string): Promise<void> {
    await withFirebaseTimeout(admin.auth().revokeRefreshTokens(uid));
  }

  /** Desativa + revoga. `auth/user-not-found` = sucesso. */
  async disableAndRevoke(uid: string): Promise<void> {
    try {
      await withFirebaseTimeout(admin.auth().updateUser(uid, { disabled: true }));
      await withFirebaseTimeout(admin.auth().revokeRefreshTokens(uid));
    } catch (err) {
      if (!isUserNotFound(err)) throw err;
    }
  }

  /** `auth/user-not-found` = sucesso. */
  async deleteUser(uid: string): Promise<void> {
    try {
      await withFirebaseTimeout(admin.auth().deleteUser(uid));
    } catch (err) {
      if (!isUserNotFound(err)) throw err;
    }
  }
}
