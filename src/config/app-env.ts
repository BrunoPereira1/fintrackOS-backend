import { Logger } from '@nestjs/common';

export const APP_ENVS = ['development', 'staging', 'homologation', 'production'] as const;

export type AppEnv = (typeof APP_ENVS)[number];

const logger = new Logger('AppEnv');
/**
 * Aviso de `APP_ENV=development` com `NODE_ENV=production` sai **uma vez por processo**: o env é
 * lido várias vezes no boot (CORS, helmet, TypeORM, Swagger), às vezes por cópias do objeto.
 */
let warnedDevOnProduction = false;

/**
 * Ambiente lógico da aplicação (`APP_ENV`), independente de `NODE_ENV` (que fica `production`
 * em toda imagem implantada):
 *  - ausente/vazio → `development` (inclui `NODE_ENV=test` do CI);
 *  - `NODE_ENV=production` sem `APP_ENV` → erro (evita subir staging com regras de dev);
 *  - `NODE_ENV=production` com `APP_ENV=development` → aceito (ex.: build de produção rodando
 *    local), mas com aviso alto no boot, uma vez: sem endurecimento de ambiente implantado.
 *    `scripts/validate-env.sh` reprova essa combinação antes do deploy;
 *  - valor fora de `development | staging | homologation | production` → erro.
 */
export function resolveAppEnv(env: NodeJS.ProcessEnv): AppEnv {
  const raw = env.APP_ENV?.trim();
  if (!raw) {
    if (env.NODE_ENV === 'production') {
      throw new Error(
        `APP_ENV is required when NODE_ENV=production (use ${APP_ENVS.join(' | ')}).`,
      );
    }
    return 'development';
  }
  if (!(APP_ENVS as readonly string[]).includes(raw)) {
    throw new Error(`Invalid APP_ENV "${raw}" (use ${APP_ENVS.join(' | ')}).`);
  }
  if (raw === 'development' && env.NODE_ENV === 'production' && !warnedDevOnProduction) {
    warnedDevOnProduction = true;
    logger.warn(
      'NODE_ENV=production with APP_ENV=development: running WITHOUT deployed-environment ' +
        'hardening (CORS allowlist/https, DB TLS, CSP upgrade). Set APP_ENV to staging | ' +
        'homologation | production on any deployed instance.',
    );
  }
  return raw as AppEnv;
}

/** Ambientes implantados (staging, homologation, production) recebem o endurecimento de segurança. */
export function isDeployedEnv(appEnv: AppEnv): boolean {
  return appEnv !== 'development';
}
