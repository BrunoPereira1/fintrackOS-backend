import Ajv, { ErrorObject, ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'fs';
import * as path from 'path';

/**
 * Teste de contrato (C12): valida uma resposta real (supertest) contra o `openapi.json`
 * versionado na raiz — o mesmo arquivo que o frontend consome.
 *
 * O schema OpenAPI 3.0 é convertido para JSON Schema antes de ir para o Ajv:
 *  - `$ref` locais (`#/components/schemas/X`) são resolvidos inline;
 *  - `allOf` de objetos é **mesclado** num único objeto (propriedades + `required`), para que a
 *    estrição abaixo funcione (com `allOf` + `additionalProperties: false` em cada parte, nenhuma
 *    resposta passaria);
 *  - `nullable: true` vira `anyOf: [schema, { type: 'null' }]`;
 *  - todo objeto sem `additionalProperties` explícito vira `additionalProperties: false`:
 *    campo na resposta que não está no schema (ex.: `userId`, coluna da entity vazando) falha.
 *    Onde o spec declara `additionalProperties: true` (ex.: `details` do erro, `info` do health),
 *    o conteúdo livre continua permitido.
 */

type Schema = Record<string, unknown>;

interface OpenApiDocument {
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: { schemas: Record<string, Schema> };
}

interface OpenApiOperation {
  responses: Record<string, { content?: Record<string, { schema: Schema }> }>;
}

/** O que o helper lê do `supertest.Response`. */
export interface ContractResponse {
  status: number;
  body: unknown;
  text?: string;
}

export type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';

/** Palavras-chave só de documentação do OpenAPI, irrelevantes para validar. */
const DOC_ONLY_KEYWORDS = new Set([
  'example',
  'examples',
  'description',
  'title',
  'deprecated',
  'readOnly',
  'writeOnly',
  'xml',
  'externalDocs',
  'discriminator',
  'nullable',
]);

const REF_PREFIX = '#/components/schemas/';

const SPEC_PATH = path.join(__dirname, '..', '..', 'openapi.json');

let cachedSpec: OpenApiDocument | undefined;
const loadSpec = (): OpenApiDocument =>
  (cachedSpec ??= JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as OpenApiDocument);

function resolveRef(spec: OpenApiDocument, ref: string): Schema {
  if (!ref.startsWith(REF_PREFIX)) throw new Error(`$ref não suportado: ${ref}`);
  const name = ref.slice(REF_PREFIX.length);
  const target = spec.components.schemas[name];
  if (!target) throw new Error(`$ref inexistente no openapi.json: ${ref}`);
  return target;
}

/** Mescla as partes (já convertidas) de um `allOf` num único schema. */
function mergeAllOf(parts: Schema[]): Schema {
  const merged: Schema = {};
  const properties: Record<string, Schema> = {};
  const required = new Set<string>();
  let hasObjectPart = false;

  for (const part of parts) {
    for (const [key, value] of Object.entries(part)) {
      if (key === 'properties') {
        hasObjectPart = true;
        Object.assign(properties, value as Record<string, Schema>);
      } else if (key === 'required') {
        (value as string[]).forEach((r) => required.add(r));
      } else if (key === 'additionalProperties') {
        // Decide no fim (estrito, a menos que alguma parte libere explicitamente)
      } else if (key === 'type' && value === 'object') {
        hasObjectPart = true;
      } else {
        if (key in merged && JSON.stringify(merged[key]) !== JSON.stringify(value)) {
          throw new Error(`allOf com "${key}" conflitante: não suportado pelo helper de contrato`);
        }
        merged[key] = value;
      }
    }
  }

  if (hasObjectPart) {
    merged.type = 'object';
    merged.properties = properties;
    if (required.size) merged.required = [...required];
    const releases = parts.find(
      (p) => p.additionalProperties !== undefined && p.additionalProperties !== false,
    );
    merged.additionalProperties = releases ? releases.additionalProperties : false;
  }
  return merged;
}

/** Converte um schema OpenAPI 3.0 em JSON Schema estrito (veja o cabeçalho). */
function toJsonSchema(spec: OpenApiDocument, schema: Schema, seen: string[] = []): Schema {
  if (typeof schema.$ref === 'string') {
    const ref = schema.$ref;
    if (seen.includes(ref)) throw new Error(`$ref recursivo não suportado: ${ref}`);
    return toJsonSchema(spec, resolveRef(spec, ref), [...seen, ref]);
  }

  let out: Schema;
  if (Array.isArray(schema.allOf)) {
    const parts = (schema.allOf as Schema[]).map((s) => toJsonSchema(spec, s, seen));
    // Irmãos do allOf (ex.: `nullable`, `example`): o `nullable` é aplicado no fim, uma vez só
    const { allOf: _allOf, nullable: _nullable, ...rest } = schema;
    out = mergeAllOf([...parts, toJsonSchema(spec, rest, seen)]);
  } else {
    out = {};
    for (const [key, value] of Object.entries(schema)) {
      if (DOC_ONLY_KEYWORDS.has(key)) continue;
      if (key === 'properties') {
        out.properties = Object.fromEntries(
          Object.entries(value as Record<string, Schema>).map(([prop, s]) => [
            prop,
            toJsonSchema(spec, s, seen),
          ]),
        );
      } else if (key === 'items') {
        out.items = toJsonSchema(spec, value as Schema, seen);
      } else if (key === 'oneOf' || key === 'anyOf') {
        out[key] = (value as Schema[]).map((s) => toJsonSchema(spec, s, seen));
      } else if (key === 'additionalProperties' && typeof value === 'object') {
        out.additionalProperties = toJsonSchema(spec, value as Schema, seen);
      } else {
        out[key] = value;
      }
    }
    const isObject = out.type === 'object' || out.properties !== undefined;
    if (isObject && out.additionalProperties === undefined) out.additionalProperties = false;
  }

  return schema.nullable === true ? { anyOf: [out, { type: 'null' }] } : out;
}

const ajv = new Ajv({ allErrors: true, strict: true, strictRequired: false });
addFormats(ajv);

const validators = new Map<string, ValidateFunction>();

function formatErrors(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .map((e) => {
      const extra =
        e.keyword === 'additionalProperties'
          ? ` (${String((e.params as { additionalProperty: string }).additionalProperty)})`
          : '';
      return `  - ${e.instancePath || '(raiz)'} ${e.message ?? e.keyword}${extra}`;
    })
    .join('\n');
}

/**
 * Falha (lança) se `res.status` não estiver documentado para `METHOD pathTemplate` no
 * `openapi.json` ou se o corpo não bater com o schema documentado para esse status.
 * Status sem `content` no spec (ex.: 204) exigem corpo vazio.
 *
 * @param pathTemplate caminho como está no spec, ex.: `/v1/cards/{id}` ou `/health`.
 */
export function expectResponseToMatchSpec(
  res: ContractResponse,
  method: HttpMethod,
  pathTemplate: string,
): void {
  const spec = loadSpec();
  const operation = spec.paths[pathTemplate]?.[method];
  const label = `${method.toUpperCase()} ${pathTemplate} → ${res.status}`;
  if (!operation) {
    throw new Error(`Operação ${method.toUpperCase()} ${pathTemplate} não existe no openapi.json`);
  }

  const response = operation.responses[String(res.status)] ?? operation.responses.default;
  if (!response) {
    throw new Error(
      `${label}: status não documentado (documentados: ${Object.keys(operation.responses).join(', ')})\n` +
        `corpo: ${JSON.stringify(res.body)}`,
    );
  }

  const schema = response.content?.['application/json']?.schema;
  if (!schema) {
    const empty = !res.text && (res.body === undefined || Object.keys(res.body ?? {}).length === 0);
    if (!empty) {
      throw new Error(`${label}: spec documenta resposta sem corpo, API devolveu ${res.text}`);
    }
    return;
  }

  const key = `${method} ${pathTemplate} ${res.status}`;
  let validate = validators.get(key);
  if (!validate) {
    validate = ajv.compile(toJsonSchema(spec, schema));
    validators.set(key, validate);
  }

  if (!validate(res.body)) {
    throw new Error(
      `${label}: corpo diverge do openapi.json\n${formatErrors(validate.errors)}\n` +
        `corpo: ${JSON.stringify(res.body, null, 2)}`,
    );
  }
}
