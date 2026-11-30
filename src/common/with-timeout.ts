/**
 * Corre `work` contra um prazo: passou de `ms`, rejeita com `onTimeout()`. Para SDKs sem timeout
 * próprio (Firebase Admin, operações do produtor BullMQ). O trabalho original não é abortado —
 * só deixa de ser esperado; o timer é sempre limpo.
 */
export function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}
