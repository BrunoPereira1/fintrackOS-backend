import { INestApplication, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { HealthCheckService, TerminusModule, TypeOrmHealthIndicator } from '@nestjs/terminus';
import * as request from 'supertest';
import { configureApp } from '../app.setup';
import { buildOpenApiDocument } from '../config/swagger.config';
import { HealthController } from './health.controller';
import { RedisHealthIndicator } from './redis.health';

const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de health (C1, C11)', () => {
  let app: INestApplication;
  let doc: any;
  const check = jest.fn().mockResolvedValue({ status: 'ok', details: {} });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: HealthCheckService, useValue: { check } },
        { provide: TypeOrmHealthIndicator, useValue: {} },
        { provide: RedisHealthIndicator, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    doc = buildOpenApiDocument(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /health/live → 200 { status: "ok" } sem autenticação e sem versão', async () => {
    const res = await request(app.getHttpServer()).get('/health/live').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('rotas sem /v1 documentadas com summary, 200 tipado e (readiness) 503', () => {
    const live = doc.paths['/health/live'].get;
    const ready = doc.paths['/health'].get;
    expect(live.summary).toMatch(/\S/);
    expect(ready.summary).toMatch(/\S/);
    expect(Object.keys(live.responses)).toEqual(['200']);
    expect(Object.keys(ready.responses).sort()).toEqual(['200', '503']);
    expect(live.responses['200'].content['application/json'].schema.$ref).toBe(
      '#/components/schemas/LivenessResponseDto',
    );
    expect(ready.responses['200'].content['application/json'].schema.$ref).toBe(
      '#/components/schemas/HealthResponseDto',
    );
    // O ApiErrorFilter global reescreve a 503 do terminus no corpo de erro padrão (C2).
    expect(ready.responses['503'].content['application/json'].schema.$ref).toBe(ERROR_REF);
    expect(ready.responses['503'].description).toMatch(/\S/);
  });

  it('GET /health com dependência fora → 503 no corpo de erro padrão', async () => {
    check.mockRejectedValueOnce(
      new ServiceUnavailableException({
        status: 'error',
        info: { database: { status: 'up' } },
        error: { redis: { status: 'down' } },
        details: { database: { status: 'up' }, redis: { status: 'down' } },
      }),
    );
    const res = await request(app.getHttpServer()).get('/health').expect(503);
    expect(res.body).toMatchObject({ statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
    expect(res.body.details.redis.status).toBe('down');
    expect(res.body.details.database.status).toBe('up');
  });

  it('HealthResponseDto descreve o corpo do terminus (status, info, error, details)', () => {
    const schema = doc.components.schemas.HealthResponseDto;
    expect(Object.keys(schema.properties).sort()).toEqual(['details', 'error', 'info', 'status']);
    expect(schema.required).toEqual(expect.arrayContaining(['status', 'details']));
    expect(schema.properties.status.enum).toEqual(['ok']);
    expect(doc.components.schemas.LivenessResponseDto.properties.status).toBeDefined();
  });
});

describe('GET /health com banco fora (terminus real)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule],
      controllers: [HealthController],
      providers: [
        {
          provide: TypeOrmHealthIndicator,
          useValue: {
            pingCheck: jest
              .fn()
              .mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=x')),
          },
        },
        {
          provide: RedisHealthIndicator,
          useValue: { isHealthy: jest.fn().mockResolvedValue({ redis: { status: 'up' } }) },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('503 com details.database só { status: down, message: unavailable }, sem vazar o erro', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(503);
    expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.body.details.database).toEqual({ status: 'down', message: 'unavailable' });
    expect(res.body.details.redis.status).toBe('up');
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('10.0.0.5');
    expect(raw).not.toContain('password');
  });
});
