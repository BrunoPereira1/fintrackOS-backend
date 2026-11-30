/**
 * Identificador seguro de um erro para log/rethrow: `code` (string) ou `name` — **nunca**
 * `message`, que em erros de SDK (Firebase, BullMQ/ioredis) pode ecoar e-mail ou outro PII.
 */
export function errorTag(err: unknown): string {
  const { code, name } = (err ?? {}) as { code?: unknown; name?: unknown };
  if (typeof code === 'string' && code !== '') return code;
  return typeof name === 'string' && name !== '' ? name : 'UnknownError';
}
