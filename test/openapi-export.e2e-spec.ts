import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..');
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

interface OpenApiDoc {
  servers?: { url: string }[];
  paths: Record<string, Record<string, { operationId?: string }>>;
  components?: { schemas?: Record<string, unknown> };
}

/** Reserializa com chaves ordenadas recursivamente (arrays mantêm a ordem). */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortKeysDeep((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/**
 * Export do OpenAPI (C11) **sem conectar**: hosts inválidos de Postgres/Redis e credenciais do
 * Firebase vazias. Se qualquer conexão fosse aberta, o processo travaria em retry (TypeORM/
 * ioredis/BullMQ) ou falharia no `initializeFirebase()` — o teste exige exit 0 em < 20 s.
 * Não precisa de banco nem Redis.
 */
describe('OpenAPI export sem conexões (e2e)', () => {
  let outDir: string;
  let outFile: string;
  let exitStatus: number | null;
  let elapsedMs: number;
  let stderr: string;
  let doc: OpenApiDoc;
  let raw: string;

  beforeAll(() => {
    outDir = mkdtempSync(path.join(tmpdir(), 'openapi-export-'));
    outFile = path.join(outDir, 'openapi.json');
    const started = Date.now();
    const result = spawnSync(
      process.execPath,
      [
        path.join(ROOT, 'node_modules/ts-node/dist/bin.js'),
        path.join(ROOT, 'scripts/export-openapi.ts'),
        outFile,
      ],
      {
        cwd: ROOT,
        timeout: 60_000,
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_ENV: 'test',
          APP_ENV: 'development',
          DB_HOST: 'invalid.invalid',
          DB_PORT: '5432',
          REDIS_HOST: 'invalid.invalid',
          REDIS_PORT: '6379',
          DATABASE_URL: '',
          REDIS_URL: '',
          FIREBASE_PROJECT_ID: '',
          FIREBASE_PRIVATE_KEY: '',
          FIREBASE_CLIENT_EMAIL: '',
        },
      },
    );
    elapsedMs = Date.now() - started;
    exitStatus = result.status;
    stderr = `${result.stderr ?? ''}${result.error ? String(result.error) : ''}`;
    if (exitStatus === 0) {
      raw = readFileSync(outFile, 'utf8');
      doc = JSON.parse(raw) as OpenApiDoc;
    }
  }, 90_000);

  afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
  });

  it('termina com exit 0 em menos de 20 s', () => {
    expect({ exitStatus, stderr }).toEqual({ exitStatus: 0, stderr: expect.any(String) });
    expect(elapsedMs).toBeLessThan(20_000);
  });

  it('tem rotas versionadas em /v1 e health sem versão; /docs fica fora', () => {
    expect(doc.paths['/v1/cards']).toBeDefined();
    expect(doc.paths['/health/live']).toBeDefined();
    expect(doc.paths['/cards']).toBeUndefined();
    expect(Object.keys(doc.paths).some((p) => p.startsWith('/docs'))).toBe(false);
  });

  it('servers é [{ url: "/" }]', () => {
    expect(doc.servers).toEqual([{ url: '/' }]);
  });

  it('todo operationId existe, é único e segue Controller_method sem o sufixo "Controller"', () => {
    const ids = Object.values(doc.paths).flatMap((item) =>
      Object.entries(item)
        .filter(([method]) => HTTP_METHODS.includes(method))
        .map(([, op]) => op.operationId),
    );
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => typeof id === 'string' && /^[A-Za-z]+_[A-Za-z0-9]+$/.test(id))).toBe(
      true,
    );
    expect(ids.some((id) => id?.includes('Controller'))).toBe(false);
    expect(new Set(ids).size).toBe(ids.length);
    expect(doc.paths['/v1/cards'].get.operationId).toBe('Cards_findAll');
  });

  it('registra ApiErrorResponseDto como componente', () => {
    expect(doc.components?.schemas?.ApiErrorResponseDto).toBeDefined();
  });

  it('grava JSON com chaves ordenadas, indentação 2 e newline final (estável para o diff do CI)', () => {
    expect(raw).toBe(`${JSON.stringify(sortKeysDeep(doc), null, 2)}\n`);
  });
});
