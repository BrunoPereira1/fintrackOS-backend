import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { isDeployedEnv, resolveAppEnv } from './app-env';

/** Origens locais usadas em `development` quando `CORS_ORIGINS` não está definida. */
export const DEV_DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://localhost:3000'];

/**
 * Allowlist de origens do CORS (C10/C18) a partir de `CORS_ORIGINS` (lista por vírgula) ou do
 * alias legado `CORS_ORIGIN`:
 *  - itens com trim, vazios descartados; `*` é sempre erro;
 *  - cada item precisa ser uma origem pura (`esquema://host[:porta]`, sem path nem barra final);
 *  - implantado (staging/homologation/production): só `https://` e lista vazia → erro de boot;
 *  - development sem a variável → `DEV_DEFAULT_CORS_ORIGINS`.
 */
export function parseCorsOrigins(env: NodeJS.ProcessEnv): string[] {
  const deployed = isDeployedEnv(resolveAppEnv(env));
  const raw = env.CORS_ORIGINS?.trim() ? env.CORS_ORIGINS : env.CORS_ORIGIN;
  const origins = (raw ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);

  if (origins.includes('*')) {
    throw new Error('CORS_ORIGINS must not contain "*" (list the allowed origins explicitly).');
  }
  if (origins.length === 0) {
    if (deployed) {
      throw new Error(
        'CORS_ORIGINS is required in deployed environments (APP_ENV != development).',
      );
    }
    return [...DEV_DEFAULT_CORS_ORIGINS];
  }

  for (const origin of origins) {
    assertOrigin(origin, deployed);
  }
  return origins;
}

function assertOrigin(origin: string, deployed: boolean): void {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(`Invalid CORS origin "${origin}" (expected scheme://host[:port]).`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Invalid CORS origin "${origin}" (expected http:// or https://).`);
  }
  // `URL.origin` não tem path nem barra final; qualquer diferença indica path/query/credenciais.
  if (url.origin !== origin) {
    throw new Error(`Invalid CORS origin "${origin}" (expected scheme://host[:port], no path).`);
  }
  if (deployed && url.protocol !== 'https:') {
    throw new Error(`CORS origin "${origin}" must use https:// in deployed environments.`);
  }
}

/**
 * Opções do CORS (C10): allowlist por callback (origem fora da lista só não recebe os
 * cabeçalhos — o navegador bloqueia; sem erro 500), sem cookies (`credentials: false`, auth é
 * Bearer), métodos/headers explícitos e `Retry-After` exposto para o cliente tratar 429.
 */
export function buildCorsOptions(allowedOrigins: string[]): CorsOptions {
  const allowed = new Set(allowedOrigins);
  return {
    origin: (origin, callback) => callback(null, origin !== undefined && allowed.has(origin)),
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Accept-Language'],
    exposedHeaders: ['Retry-After'],
    maxAge: 600,
  };
}
