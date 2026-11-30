import { INestApplication } from '@nestjs/common';
import { OpenAPIObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { configureApp } from '../app.setup';
import { AssetsController } from '../assets/assets.controller';
import { AuthController } from '../auth/auth.controller';
import { CardInvoicesController } from '../cards/card-invoices.controller';
import { CardsController } from '../cards/cards.controller';
import { ContactsController } from '../contacts/contacts.controller';
import { InstallmentsController } from '../installments/installments.controller';
import { ReportsController } from '../reports/reports.controller';
import { SplitsController } from '../splits/splits.controller';
import { TransactionsController } from '../transactions/transactions.controller';
import { UsersController } from '../users/users.controller';
import { buildOpenApiDocument, nullableRefsAsAllOf, openApiOperationId } from './swagger.config';

const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Swagger: 503 AUTH_PROVIDER_UNAVAILABLE em toda rota autenticada', () => {
  let app: INestApplication;
  let doc: any;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        AssetsController,
        AuthController,
        CardInvoicesController,
        CardsController,
        ContactsController,
        InstallmentsController,
        ReportsController,
        SplitsController,
        TransactionsController,
        UsersController,
      ],
    })
      .useMocker(() => ({}))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    doc = buildOpenApiDocument(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  const authenticatedOps = (): [string, any][] =>
    Object.entries(doc.paths as Record<string, Record<string, any>>).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([method, op]) => HTTP_METHODS.includes(method) && op.security?.length)
        .map(([method, op]): [string, any] => [`${method.toUpperCase()} ${path}`, op]),
    );

  it('a varredura enxerga as rotas autenticadas (GET /v1/cards, GET /v1/users/me, logout)', () => {
    const names = authenticatedOps().map(([name]) => name);
    expect(names).toEqual(
      expect.arrayContaining(['GET /v1/cards', 'GET /v1/users/me', 'POST /v1/auth/logout']),
    );
    expect(names).not.toContain('POST /v1/auth/register');
  });

  it('toda rota com firebase-jwt declara 503 com ApiErrorResponseDto citando AUTH_PROVIDER_UNAVAILABLE', () => {
    const missing = authenticatedOps()
      .filter(([, op]) => {
        const res = op.responses?.['503'];
        return (
          !res ||
          res.content?.['application/json']?.schema?.$ref !== ERROR_REF ||
          !String(res.description).includes('AUTH_PROVIDER_UNAVAILABLE')
        );
      })
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  it('F7: todo número do contrato é integer, exceto averagePrice/currentQuantity de ativo (C15)', () => {
    const decimals = new Set(['averagePrice', 'currentQuantity']);
    const offenders: string[] = [];
    for (const [name, schema] of Object.entries(doc.components.schemas as Record<string, any>)) {
      for (const [key, prop] of Object.entries((schema.properties ?? {}) as Record<string, any>)) {
        if (prop.type === 'number' && !decimals.has(key)) offenders.push(`${name}.${key}`);
      }
    }
    for (const [path, item] of Object.entries(doc.paths as Record<string, Record<string, any>>)) {
      for (const [method, op] of Object.entries(item)) {
        for (const p of op.parameters ?? []) {
          if (p.schema?.type === 'number') offenders.push(`${method} ${path} ?${p.name}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('F5: documentType usa o mesmo $ref DocumentType em RegisterDto, UpdateProfileDto e UserResponseDto', () => {
    const ref = '#/components/schemas/DocumentType';
    const s = doc.components.schemas;
    expect(s.RegisterDto.properties.documentType.$ref).toBe(ref);
    expect(JSON.stringify(s.UpdateProfileDto.properties.documentType)).toContain(ref);
    expect(JSON.stringify(s.UserResponseDto.properties.documentType)).toContain(ref);
  });

  it('F8: CreateTransactionDto.cardId tem format uuid', () => {
    expect(doc.components.schemas.CreateTransactionDto.properties.cardId.format).toBe('uuid');
  });

  it.each([['/v1/cards'], ['/v1/users/me']])('GET %s documenta 503', (path) => {
    expect(doc.paths[path].get.responses['503'].description).toContain('AUTH_PROVIDER_UNAVAILABLE');
  });
});

describe('nullableRefsAsAllOf', () => {
  const doc = (properties: Record<string, unknown>) =>
    ({
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: {},
      components: { schemas: { Dto: { type: 'object', properties } } },
    }) as unknown as OpenAPIObject;

  it('$ref com nullable vira allOf + nullable (OpenAPI 3.0 ignora irmãos de $ref)', () => {
    const d = nullableRefsAsAllOf(
      doc({ m: { $ref: '#/components/schemas/PaymentMethod', example: 'pix', nullable: true } }),
    );
    expect((d.components!.schemas!.Dto as { properties: unknown }).properties).toEqual({
      m: {
        allOf: [{ $ref: '#/components/schemas/PaymentMethod' }],
        example: 'pix',
        nullable: true,
      },
    });
  });

  it('não mexe em $ref sem nullable nem em propriedades comuns', () => {
    const properties = {
      a: { $ref: '#/components/schemas/X', example: 'x' },
      b: { type: 'string', nullable: true },
      c: { allOf: [{ $ref: '#/components/schemas/Y' }], nullable: true },
    };
    const d = nullableRefsAsAllOf(doc(structuredClone(properties)));
    expect((d.components!.schemas!.Dto as { properties: unknown }).properties).toEqual(properties);
  });
});

describe('openApiOperationId', () => {
  it('remove o sufixo Controller e junta com o método: Cards_findAll', () => {
    expect(openApiOperationId('CardsController', 'findAll')).toBe('Cards_findAll');
  });

  it('só remove "Controller" no fim do nome', () => {
    expect(openApiOperationId('ControllerProbeController', 'get')).toBe('ControllerProbe_get');
    expect(openApiOperationId('Health', 'live')).toBe('Health_live');
  });
});
