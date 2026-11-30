/**
 * Gera o `openapi.json` versionado (C11) **sem conectar** em Postgres, Redis, BullMQ ou Firebase.
 *
 * Uso: `npm run openapi:export` (grava `openapi.json` na raiz) ou
 * `ts-node scripts/export-openapi.ts <arquivo>` (o e2e grava num diretório temporário).
 *
 * Mecanismo: `NestFactory.create(AppModule, { preview: true })` monta o grafo de módulos e lê a
 * metadata de rotas/DTOs, mas não instancia providers nem roda hooks de ciclo de vida — nenhuma
 * factory de conexão (TypeORM, cache Redis, storage do throttler, BullMQ) nem o construtor do
 * `FirebaseAdminService` é executado. Provado por `test/openapi-export.e2e-spec.ts` (hosts
 * inválidos + credenciais vazias → exit 0 rápido).
 */
import { NestFactory } from '@nestjs/core';
import { writeFileSync } from 'fs';
import * as path from 'path';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { buildOpenApiDocument } from '../src/config';

/** Chaves de objeto em ordem alfabética, recursivamente; arrays mantêm a ordem (diff estável). */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((key) => [key, sortKeysDeep(obj[key])]),
    );
  }
  return value;
}

async function exportOpenApi(): Promise<void> {
  const outFile = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'openapi.json'));

  const app = await NestFactory.create(AppModule, {
    preview: true,
    logger: false,
    abortOnError: false,
  });
  configureApp(app, { server: false });

  const document = buildOpenApiDocument(app);
  writeFileSync(outFile, `${JSON.stringify(sortKeysDeep(document), null, 2)}\n`);
  await app.close();

  const relative = path.relative(process.cwd(), outFile);
  console.log(`OpenAPI gravado em ${relative.startsWith('..') ? outFile : relative}`);
}

exportOpenApi().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
