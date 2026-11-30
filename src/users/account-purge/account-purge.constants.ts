export const ACCOUNT_PURGE_QUEUE = 'account-purge';

export interface AccountPurgePayload {
  userId: string;
  firebaseUid: string;
}

/** BullMQ 5 rejeita ids customizados com ':' — não usar esse separador. */
export const accountPurgeJobId = (userId: string): string => `account-purge-${userId}`;
