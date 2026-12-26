import { INestApplication, ParseUUIDPipe, Type } from '@nestjs/common';
import { METHOD_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { OpenAPIObject } from '@nestjs/swagger';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { getMetadataStorage, ValidationTypes } from 'class-validator';
import { openApiOperationId } from './swagger.config';

/**
 * Trava C21 (spec `docs/specs/2026-12-08-limites-no-schema.md` §4): compara o que o
 * class-validator (e o `ParseUUIDPipe` de rota) valida em body, query e path com o que o documento
 * OpenAPI publica, nos dois sentidos, pelo mapeamento da §4.1. Usada só em teste.
 */

type ValidationMetadata = ReturnType<
  ReturnType<typeof getMetadataStorage>['getTargetValidationMetadatas']
>[number];

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado como JSON */
type Schema = Record<string, any>;

/** Validador sem equivalente no OpenAPI 3.0 (spec §4.2): isento do mapeamento; exige `description`. */
export const INEXPRESSIBLE: Record<string, { validator: string; reason: string }> = {
  'RegisterDto.document': {
    validator: 'isValidDocument',
    reason:
      'Dígito verificador de CPF/CNPJ e regra por documentType não cabem em OpenAPI 3.0 sem oneOf (mudaria o tipo gerado, C19)',
  },
  'UpdateProfileDto.document': {
    validator: 'isValidDocument',
    reason:
      'Dígito verificador de CPF/CNPJ e regra por documentType não cabem em OpenAPI 3.0 sem oneOf (mudaria o tipo gerado, C19)',
  },
  'DeleteAccountDto.confirmation': {
    validator: 'isOptional',
    reason:
      'Valor exato "EXCLUIR" conferido no controller (D36); @IsOptional de propósito, mas o schema documenta o campo como obrigatório',
  },
};

/** `null` limpa o campo por decisão registrada (C8; e-mail do contato saiu, C27): exige `nullable`. */
export const CLEARABLE_BY_DECISION: readonly string[] = [
  'UpdateContactDto.phone',
  'UpdateTransactionDto.category',
];

/**
 * `@IsOptional` cujo efeito de `null` difere de omitir sem decisão do usuário (spec §4.3): o schema
 * **não** declara `nullable` até a decisão.
 */
export const PENDING_NULL_FINDINGS: readonly string[] = [];

export interface InputLimitLists {
  inexpressible: Record<string, { validator: string; reason: string }>;
  clearableByDecision: readonly string[];
  pendingNullFindings: readonly string[];
}

const DEFAULT_LISTS: InputLimitLists = {
  inexpressible: INEXPRESSIBLE,
  clearableByDecision: CLEARABLE_BY_DECISION,
  pendingNullFindings: PENDING_NULL_FINDINGS,
};

/** Palavras-chave de limite/formato: presentes no schema, exigem validador correspondente. */
const LIMIT_KEYWORDS = [
  'enum',
  'exclusiveMaximum',
  'exclusiveMinimum',
  'format',
  'maxItems',
  'maxLength',
  'maximum',
  'minItems',
  'minLength',
  'minimum',
  'multipleOf',
  'pattern',
  'uniqueItems',
] as const;

const NUMERIC_KEYWORD: Record<string, string> = {
  arrayMaxSize: 'maxItems',
  arrayMinSize: 'minItems',
  max: 'maximum',
  maxLength: 'maxLength',
  min: 'minimum',
  minLength: 'minLength',
};

const TYPE_OF_VALIDATOR: Record<string, string> = {
  isArray: 'array',
  isBoolean: 'boolean',
  isInt: 'integer',
  isNumber: 'number',
  isString: 'string',
};

/** Par do `@IsIsoDate()` (e da data da transação): `@Matches` + `@IsDateString` → `format: date`. */
const ISO_DATE_SOURCE = /^\d{4}-\d{2}-\d{2}$/.source;

type Location = 'body' | 'query' | 'path';

interface FieldContext {
  /** `Dto.campo`: chave das listas de exceção. */
  key: string;
  /** Prefixo da mensagem: `Dto.campo` (body) ou `METHOD /path.campo` (query/path). */
  label: string;
  location: Location;
  schema: Schema;
  required: boolean;
  hasDefault: boolean;
  components: Record<string, Schema>;
  lists: InputLimitLists;
}

interface Expectation {
  type?: string;
  enumValues?: unknown[];
  keywords: Map<string, { value: unknown; by: string }>;
  problems: string[];
}

const show = (v: unknown): string => JSON.stringify(v);

const isBuiltin = (t: unknown): boolean =>
  [String, Number, Boolean, Object, Array, Date, undefined].includes(t as never);

const metadatasOf = (dto: Type<unknown>): ValidationMetadata[] =>
  getMetadataStorage().getTargetValidationMetadatas(dto, '', true, false);

const validatorName = (m: ValidationMetadata): string => m.name ?? m.type;

function regexOf(m: ValidationMetadata): { source: string; flags: string } {
  const [pattern, modifiers] = m.constraints ?? [];
  return pattern instanceof RegExp
    ? { source: pattern.source, flags: pattern.flags }
    : { source: String(pattern), flags: String(modifiers ?? '') };
}

function validatorLabel(m: ValidationMetadata): string {
  const name = validatorName(m);
  if (name === 'matches') {
    const { source, flags } = regexOf(m);
    return `matches(/${source}/${flags})`;
  }
  if (name in NUMERIC_KEYWORD) return `${name}(${m.constraints?.[0]})`;
  return name;
}

function resolveRef(schema: Schema | undefined, components: Record<string, Schema>): Schema {
  if (!schema) return {};
  const ref: unknown = schema.$ref ?? schema.allOf?.[0]?.$ref;
  if (typeof ref !== 'string') return schema;
  return components[ref.replace('#/components/schemas/', '')] ?? {};
}

/** `10 ** -places` como o literal escrito no `@ApiProperty` (`10 ** -4` é 0.00009999…; `1e-4` é 0.0001). */
function stepOf(places: number): number {
  return Number(`1e-${places}`);
}

function expectationOf(metas: ValidationMetadata[], ctx: FieldContext): Expectation {
  const exp: Expectation = { keywords: new Map(), problems: [] };
  const exempt = ctx.lists.inexpressible[ctx.key]?.validator;
  const regexes: { source: string; flags: string; by: string }[] = [];
  let dateString: string | undefined;

  for (const m of metas) {
    const name = validatorName(m);
    if (m.type === ValidationTypes.CONDITIONAL_VALIDATION) continue;
    if (m.type === ValidationTypes.NESTED_VALIDATION) continue;
    if (name === exempt) continue;
    if (m.each) {
      exp.problems.push(`${validatorLabel(m)} com each: true → não suportado pela trava`);
      continue;
    }
    if (name in TYPE_OF_VALIDATOR) exp.type = TYPE_OF_VALIDATOR[name];

    switch (name) {
      case 'isString':
      case 'isInt':
      case 'isBoolean':
      case 'isArray':
        break;
      case 'isNumber': {
        const places = (m.constraints?.[0] as { maxDecimalPlaces?: number } | undefined)
          ?.maxDecimalPlaces;
        if (places !== undefined) {
          exp.problems.push(
            'isNumber({ maxDecimalPlaces }) → proibido (C25): use @MaxDecimalPlaces',
          );
        }
        break;
      }
      case 'maxDecimalPlaces': {
        const places = m.constraints?.[0] as number;
        exp.keywords.set('multipleOf', {
          value: stepOf(places),
          by: `maxDecimalPlaces(${places})`,
        });
        break;
      }
      case 'isEnum':
        exp.enumValues = m.constraints?.[1] as unknown[];
        break;
      case 'isIn':
        exp.enumValues = m.constraints?.[0] as unknown[];
        break;
      case 'isUuid':
        if (m.constraints?.[0] !== undefined && m.constraints[0] !== 'all') {
          exp.problems.push(`isUuid(${show(m.constraints[0])}) → format uuid é mais frouxo`);
        }
        exp.keywords.set('format', { value: 'uuid', by: 'isUuid' });
        break;
      case 'isEmail':
        exp.keywords.set('format', { value: 'email', by: 'isEmail' });
        break;
      case 'isDateString':
        dateString = validatorLabel(m);
        break;
      case 'matches':
        regexes.push({ ...regexOf(m), by: validatorLabel(m) });
        break;
      default:
        if (name in NUMERIC_KEYWORD) {
          exp.keywords.set(NUMERIC_KEYWORD[name], {
            value: m.constraints?.[0],
            by: validatorLabel(m),
          });
        } else {
          exp.problems.push(`${name} → validador desconhecido (fora de INEXPRESSIBLE)`);
        }
    }
  }

  if (dateString) {
    const pair = regexes.findIndex((r) => r.source === ISO_DATE_SOURCE && r.flags === '');
    if (pair >= 0) {
      regexes.splice(pair, 1);
      exp.keywords.set('format', { value: 'date', by: 'isDateString + matches(YYYY-MM-DD)' });
    } else {
      exp.problems.push(`${dateString} sem o par @Matches(YYYY-MM-DD) → sem equivalente`);
    }
  }

  const plain = regexes.filter((r) => {
    if (r.flags === '') return true;
    exp.problems.push(`${r.by} → flags proibidas ("${r.flags}"): pattern não tem flags`);
    return false;
  });
  if (plain.length > 1) {
    exp.problems.push(`${plain.map((r) => r.by).join(' + ')} → mais de um @Matches`);
  } else if (plain.length === 1) {
    exp.keywords.set('pattern', { value: plain[0].source, by: plain[0].by });
  }
  return exp;
}

/**
 * `true` se algum `@IsOptional`/`@ValidateIf` pula a validação para esse valor. Avalia a condição
 * só com o próprio valor (objeto `{ [property]: value }`): condição cross-field não é suportada
 * (ver patterns.md §DTOs).
 */
function skippedFor(metas: ValidationMetadata[], property: string, value: unknown): boolean {
  return metas
    .filter((m) => m.type === ValidationTypes.CONDITIONAL_VALIDATION)
    .some(
      (m) =>
        !(m.constraints[0] as (o: object, v: unknown) => boolean)({ [property]: value }, value),
    );
}

function compareField(property: string, metas: ValidationMetadata[], ctx: FieldContext): string[] {
  const out: string[] = [];
  const add = (msg: string) => out.push(`${ctx.label}: ${msg}`);
  const { schema, components, lists } = ctx;
  const exp = expectationOf(metas, ctx);
  exp.problems.forEach(add);

  // Tipo
  if (exp.type && schema.type !== exp.type) {
    add(
      schema.type === undefined
        ? `${Object.entries(TYPE_OF_VALIDATOR).find(([, t]) => t === exp.type)?.[0]} → falta type ${exp.type}`
        : `type diverge (schema ${schema.type}, validador ${exp.type})`,
    );
  }

  // Enum (compara o conjunto de valores; `$ref`/`allOf` resolvidos no componente)
  const actualEnum: unknown[] | undefined = resolveRef(schema, components).enum;
  if (exp.enumValues) {
    const want = [...new Set(exp.enumValues.map(show))].sort();
    const have = actualEnum ? [...new Set(actualEnum.map(show))].sort() : undefined;
    if (!have) add(`enum [${want.join(', ')}] → falta enum`);
    else if (show(want) !== show(have)) {
      add(`enum diverge (schema [${have.join(', ')}], validador [${want.join(', ')}])`);
    }
  } else if (actualEnum) {
    add(`enum ${show(actualEnum)} no schema sem validador`);
  }

  // Limites e formatos
  for (const kw of LIMIT_KEYWORDS) {
    if (kw === 'enum') continue;
    const want = exp.keywords.get(kw);
    const have = schema[kw];
    if (want && have === undefined) add(`${want.by} → falta ${kw} ${show(want.value)}`);
    else if (want && have !== want.value) {
      add(`${kw} diverge (schema ${show(have)}, validador ${show(want.value)})`);
    } else if (!want && have !== undefined) add(`${kw} ${show(have)} no schema sem validador`);
  }

  const exception = lists.inexpressible[ctx.key];
  if (exception && !schema.description) {
    add(`falta description (INEXPRESSIBLE ${exception.validator}: ${exception.reason})`);
  }
  if (exception?.validator === 'isOptional') return out; // obrigatório/nullable fora da trava

  // Obrigatoriedade: `@IsOptional`/`@ValidateIf(v !== undefined)` ou valor padrão → fora de required
  const optional = skippedFor(metas, property, undefined) || ctx.hasDefault;
  if (ctx.location !== 'path') {
    if (optional && ctx.required) {
      add(`${ctx.hasDefault ? 'valor padrão' : 'opcional'} → sobra required`);
    }
    if (!optional && !ctx.required) add('obrigatório → falta required');
  }

  // nullable (C22, spec §4.3): só body
  if (ctx.location === 'body') {
    const acceptsNull = skippedFor(metas, property, null);
    const nullable = schema.nullable === true;
    const pending = lists.pendingNullFindings.includes(ctx.key);
    if (acceptsNull && !pending && !nullable) add('@IsOptional aceita null → falta nullable: true');
    if (nullable && !acceptsNull) add('nullable: true sem @IsOptional (null → 400)');
    if (nullable && pending) add('nullable: true em PENDING_NULL_FINDINGS (aguarda decisão)');
    if (lists.clearableByDecision.includes(ctx.key) && !acceptsNull) {
      add('em CLEARABLE_BY_DECISION mas não aceita null');
    }
  }
  return out;
}

function groupByProperty(dto: Type<unknown>): Map<string, ValidationMetadata[]> {
  const byProperty = new Map<string, ValidationMetadata[]>();
  for (const m of metadatasOf(dto)) {
    byProperty.set(m.propertyName, [...(byProperty.get(m.propertyName) ?? []), m]);
  }
  return byProperty;
}

function defaultOf(dto: Type<unknown>, property: string): boolean {
  try {
    return (new dto() as Record<string, unknown>)[property] !== undefined;
  } catch {
    return false;
  }
}

/** Classe do `@ValidateNested`: `type` do `@ApiProperty` (cobre arrays) ou `design:type`. */
function nestedClassOf(dto: Type<unknown>, property: string): Type<unknown> | undefined {
  const api = Reflect.getMetadata(DECORATORS.API_MODEL_PROPERTIES, dto.prototype, property) as
    | { type?: unknown }
    | undefined;
  let t: unknown = api?.type;
  if (typeof t === 'function' && !t.prototype) t = (t as () => unknown)();
  if (Array.isArray(t)) t = t[0];
  if (typeof t !== 'function' || isBuiltin(t)) {
    t = Reflect.getMetadata('design:type', dto.prototype, property);
  }
  return typeof t === 'function' && !isBuiltin(t) ? (t as Type<unknown>) : undefined;
}

function checkBodyDto(
  dto: Type<unknown>,
  components: Record<string, Schema>,
  lists: InputLimitLists,
  visited: Set<Type<unknown>>,
): string[] {
  if (visited.has(dto)) return [];
  visited.add(dto);
  const component = components[dto.name];
  if (!component) return [`${dto.name}: componente ausente no documento`];

  const out: string[] = [];
  const properties: Record<string, Schema> = component.properties ?? {};
  const required: string[] = component.required ?? [];
  const byProperty = groupByProperty(dto);

  for (const name of Object.keys(properties)) {
    if (!byProperty.has(name)) {
      out.push(`${dto.name}.${name}: no schema sem validador (whitelist recusa o campo)`);
    }
  }
  for (const [property, metas] of byProperty) {
    const key = `${dto.name}.${property}`;
    if (!properties[property]) {
      out.push(`${key}: ausente no schema`);
      continue;
    }
    out.push(
      ...compareField(property, metas, {
        key,
        label: key,
        location: 'body',
        schema: properties[property],
        required: required.includes(property),
        hasDefault: defaultOf(dto, property),
        components,
        lists,
      }),
    );
    if (metas.some((m) => m.type === ValidationTypes.NESTED_VALIDATION)) {
      const nested = nestedClassOf(dto, property);
      if (nested) out.push(...checkBodyDto(nested, components, lists, visited));
      else out.push(`${key}: @ValidateNested sem classe resolvível`);
    }
  }
  return out;
}

interface Operation {
  route: string;
  op: Schema;
}

function operationsById(doc: OpenAPIObject): Map<string, Operation> {
  const map = new Map<string, Operation>();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const [method, op] of Object.entries(item as Record<string, Schema>)) {
      if (op?.operationId)
        map.set(op.operationId, { route: `${method.toUpperCase()} ${path}`, op });
    }
  }
  return map;
}

function parameterOf(op: Schema, name: string, location: Location): Schema | undefined {
  return (op.parameters as Schema[] | undefined)?.find((p) => p.name === name && p.in === location);
}

function checkParamDto(
  dto: Type<unknown>,
  location: Location,
  { route, op }: Operation,
  components: Record<string, Schema>,
  lists: InputLimitLists,
): { divergences: string[]; names: string[] } {
  const out: string[] = [];
  const byProperty = groupByProperty(dto);
  for (const [property, metas] of byProperty) {
    const label = `${route}.${property}`;
    const parameter = parameterOf(op, property, location);
    if (!parameter) {
      out.push(`${label}: parâmetro ausente no schema`);
      continue;
    }
    out.push(
      ...compareField(property, metas, {
        key: `${dto.name}.${property}`,
        label,
        location,
        schema: { description: parameter.description, ...(parameter.schema ?? {}) },
        required: parameter.required === true,
        hasDefault: defaultOf(dto, property),
        components,
        lists,
      }),
    );
  }
  return { divergences: out, names: [...byProperty.keys()] };
}

function isParseUuidPipe(pipe: unknown): boolean {
  return pipe === ParseUUIDPipe || pipe instanceof ParseUUIDPipe;
}

function checkNamedParam(
  name: string,
  location: Location,
  pipes: unknown[],
  { route, op }: Operation,
): string[] {
  const label = `${route}.${name}`;
  const parameter = parameterOf(op, name, location);
  if (!parameter) return [`${label}: parâmetro ausente no schema`];
  const out: string[] = [];
  const unknownPipes = pipes.filter((p) => !isParseUuidPipe(p));
  unknownPipes.forEach((p) =>
    out.push(
      `${label}: pipe ${(p as { name?: string }).name ?? (p as object).constructor.name} desconhecido`,
    ),
  );
  const uuid = pipes.some(isParseUuidPipe);
  const format: unknown = parameter.schema?.format;
  if (uuid && format === undefined) out.push(`${label}: ParseUUIDPipe → falta format uuid`);
  else if (uuid && format !== 'uuid') {
    out.push(`${label}: format diverge (schema ${show(format)}, validador "uuid")`);
  } else if (!uuid && format !== undefined) {
    out.push(`${label}: format ${show(format)} no schema sem validador`);
  }
  for (const kw of LIMIT_KEYWORDS) {
    if (kw !== 'format' && parameter.schema?.[kw] !== undefined) {
      out.push(`${label}: ${kw} ${show(parameter.schema[kw])} no schema sem validador`);
    }
  }
  return out;
}

interface RouteArg {
  index: number;
  data?: unknown;
  pipes?: unknown[];
}

/**
 * Divergências entre validação e documento, ordenadas e sem repetição. Cada item:
 * `"<Dto|METHOD /path>.<campo>: <validador> → falta/diverge <palavra-chave>"`. Os DTOs de entrada
 * são descobertos pelas rotas (`@Body`/`@Query`/`@Param` + `design:paramtypes`), inclusive os
 * aninhados por `@ValidateNested` e o herdado por `PartialType`/`OmitType`/`PaginationDto`.
 */
export function findInputLimitDivergences(
  _app: INestApplication,
  doc: OpenAPIObject,
  controllers: Type<unknown>[],
  lists: Partial<InputLimitLists> = {},
): string[] {
  const effective: InputLimitLists = { ...DEFAULT_LISTS, ...lists };
  const components = (doc.components?.schemas ?? {}) as Record<string, Schema>;
  const operations = operationsById(doc);
  const visited = new Set<Type<unknown>>();
  const out: string[] = [];

  for (const controller of controllers) {
    if (Reflect.getMetadata(DECORATORS.API_EXCLUDE_CONTROLLER, controller)?.[0]) continue;
    const proto = controller.prototype as Record<string, unknown>;
    // Só métodos próprios: os herdados de controller base não são percorridos (nenhum herda hoje).
    for (const method of Object.getOwnPropertyNames(proto)) {
      const handler = proto[method];
      if (method === 'constructor' || typeof handler !== 'function') continue;
      if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
      if (Reflect.getMetadata(DECORATORS.API_EXCLUDE_ENDPOINT, handler)?.disable) continue;

      const operationId = openApiOperationId(controller.name, method);
      const operation = operations.get(operationId);
      if (!operation) {
        out.push(`${operationId}: rota sem operação no documento`);
        continue;
      }

      const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ?? {}) as Record<
        string,
        RouteArg
      >;
      const paramTypes = (Reflect.getMetadata('design:paramtypes', proto, method) ??
        []) as unknown[];
      const declared: Record<'query' | 'path', string[]> = { query: [], path: [] };

      for (const [key, arg] of Object.entries(args)) {
        const kind = Number(key.split(':')[0]);
        const location: Location | undefined =
          kind === RouteParamtypes.BODY
            ? 'body'
            : kind === RouteParamtypes.QUERY
              ? 'query'
              : kind === RouteParamtypes.PARAM
                ? 'path'
                : undefined;
        if (!location || !/^\d+$/.test(key.split(':')[0])) continue;
        const type = paramTypes[arg.index] as Type<unknown> | undefined;
        const pipes = arg.pipes ?? [];

        if (location === 'body') {
          if (typeof arg.data === 'string') {
            out.push(`${operation.route}: @Body('${arg.data}') não suportado pela trava`);
          } else if (typeof type !== 'function' || isBuiltin(type)) {
            out.push(`${operation.route}: corpo sem DTO`);
          } else {
            const ref = operation.op.requestBody?.content?.['application/json']?.schema?.$ref;
            if (ref !== `#/components/schemas/${type.name}`) {
              out.push(`${operation.route}: requestBody não referencia ${type.name}`);
            }
            out.push(...checkBodyDto(type, components, effective, visited));
          }
          continue;
        }

        if (typeof arg.data === 'string') {
          declared[location].push(arg.data);
          out.push(...checkNamedParam(arg.data, location, pipes, operation));
        } else if (typeof type === 'function' && !isBuiltin(type)) {
          const result = checkParamDto(type, location, operation, components, effective);
          declared[location].push(...result.names);
          out.push(...result.divergences);
        } else {
          out.push(`${operation.route}: @${location === 'query' ? 'Query' : 'Param'}() sem DTO`);
        }
      }

      for (const p of (operation.op.parameters ?? []) as Schema[]) {
        if (
          (p.in === 'query' || p.in === 'path') &&
          !declared[p.in as 'query' | 'path'].includes(p.name)
        ) {
          out.push(`${operation.route}.${p.name}: parâmetro no schema sem validador`);
        }
      }
    }
  }
  return [...new Set(out)].sort();
}
