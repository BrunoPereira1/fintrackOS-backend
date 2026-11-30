import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const SCRIPT = path.resolve(__dirname, '../../scripts/validate-env.sh');

/** Ambiente implantado válido (só placeholders); cada teste muda o que precisa. */
const STAGING: Record<string, string> = {
  NODE_ENV: 'production',
  APP_ENV: 'staging',
  PORT: '3001',
  DB_HOST: 'db.example.internal',
  DB_PORT: '5432',
  DB_USERNAME: 'fintrack',
  DB_PASSWORD: 'placeholder',
  DB_NAME: 'fintrack',
  REDIS_HOST: 'redis.example.internal',
  REDIS_PORT: '6379',
  REDIS_PASSWORD: 'placeholder',
  CORS_ORIGINS: 'https://app.example.com',
  FIREBASE_PROJECT_ID: 'placeholder',
  FIREBASE_PRIVATE_KEY: 'placeholder',
  FIREBASE_CLIENT_EMAIL: 'placeholder@example.com',
};

/**
 * Roda `scripts/validate-env.sh` num diretório temporário vazio (o script carrega `.env` do
 * diretório atual — assim nunca lê o `.env` real) e só com as variáveis informadas.
 */
function run(env: Record<string, string | undefined>) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'validate-env-'));
  try {
    const clean = Object.fromEntries(
      Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
    );
    const res = spawnSync('bash', [SCRIPT], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...clean },
    });
    return { status: res.status, out: `${res.stdout}${res.stderr}` };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe('scripts/validate-env.sh', () => {
  it('ambiente implantado completo → exit 0', () => {
    expect(run(STAGING).status).toBe(0);
  });

  it('F16: NODE_ENV=production com APP_ENV=development → falha com mensagem clara', () => {
    const { status, out } = run({ ...STAGING, APP_ENV: 'development' });
    expect(status).toBe(1);
    expect(out).toMatch(/APP_ENV=development.*NODE_ENV=production/);
  });

  it('NODE_ENV=production sem APP_ENV continua falhando', () => {
    const { status, out } = run({ ...STAGING, APP_ENV: undefined });
    expect(status).toBe(1);
    expect(out).toContain('APP_ENV é obrigatória');
  });

  it('APP_ENV com espaços é aceito como o boot (resolveAppEnv faz trim)', () => {
    expect(run({ ...STAGING, APP_ENV: ' staging ' }).status).toBe(0);
  });

  it('F16: CORS_ORIGINS só com espaços em ambiente implantado → falha (como parseCorsOrigins)', () => {
    const { status, out } = run({ ...STAGING, CORS_ORIGINS: '   ' });
    expect(status).toBe(1);
    expect(out).toContain('CORS_ORIGINS não está definida ou está vazia');
  });

  it('CORS_ORIGINS só com vírgulas/espaços → falha (lista vazia no boot)', () => {
    expect(run({ ...STAGING, CORS_ORIGINS: ' , ' }).status).toBe(1);
  });

  it('CORS_ORIGINS em branco + alias CORS_ORIGIN preenchido → passa com aviso do alias', () => {
    const { status, out } = run({
      ...STAGING,
      CORS_ORIGINS: '  ',
      CORS_ORIGIN: ' https://app.example.com ',
    });
    expect(status).toBe(0);
    expect(out).toContain('CORS_ORIGIN (alias legado)');
  });

  it('CORS_ORIGIN (alias) só com espaços → falha', () => {
    expect(run({ ...STAGING, CORS_ORIGINS: undefined, CORS_ORIGIN: '  ' }).status).toBe(1);
  });
});
