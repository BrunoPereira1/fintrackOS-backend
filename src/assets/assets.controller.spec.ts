import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { configureApp } from '../app.setup';
import { buildOpenApiDocument } from '../config/swagger.config';
import { AuthGuard } from '../auth/guards/auth.guard';
import { TierGuard } from '../auth/guards/tier.guard';
import { Plan } from '../users/enums/plan.enum';
import { AssetsController } from './assets.controller';
import { AssetsService } from './assets.service';
import { Asset, AssetStatus, AssetType } from './entities/asset.entity';
import { UpdateAssetDto } from './dto/update-asset.dto';
import { CreateAssetDto } from './dto/create-asset.dto';

const USER = { id: 'user-uuid-1', plan: Plan.PREMIUM };
const ID = '6f1c7a52-3b0e-4c1e-9a55-0d8a2b7e9f10';
const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';

const asset = (over: Record<string, unknown> = {}): Asset =>
  ({
    id: ID,
    name: 'PETR4',
    type: AssetType.STOCKS,
    status: AssetStatus.ACTIVE,
    averagePrice: '37.420000',
    currentQuantity: '100.000000',
    acquisitionDate: '2026-01-15',
    userId: USER.id,
    createdAt: new Date('2026-01-15T10:00:00.000Z'),
    updatedAt: new Date('2026-01-16T10:00:00.000Z'),
    ...over,
  }) as unknown as Asset;

const EXPECTED = {
  id: ID,
  name: 'PETR4',
  type: 'stocks',
  status: 'active',
  averagePrice: 37.42,
  currentQuantity: 100,
  acquisitionDate: '2026-01-15',
  createdAt: '2026-01-15T10:00:00.000Z',
  updatedAt: '2026-01-16T10:00:00.000Z',
};

const valid = {
  name: 'PETR4',
  type: 'stocks',
  averagePrice: 37.42,
  currentQuantity: 100,
  acquisitionDate: '2026-01-15',
};

describe('UpdateAssetDto', () => {
  it('null explícito em qualquer campo é inválido (nunca 500 no banco)', async () => {
    for (const field of Object.keys(valid)) {
      const errors = await validate(plainToInstance(UpdateAssetDto, { [field]: null }));
      expect(errors.map((e) => e.property)).toEqual([field]);
    }
  });

  it('corpo vazio e campos parciais válidos passam', async () => {
    expect(await validate(plainToInstance(UpdateAssetDto, {}))).toEqual([]);
    expect(await validate(plainToInstance(UpdateAssetDto, { name: 'VALE3' }))).toEqual([]);
  });
});

describe('CreateAssetDto.acquisitionDate', () => {
  it('só YYYY-MM-DD estrito (data-hora com fuso e data inexistente → inválido)', async () => {
    for (const acquisitionDate of ['2026-01-15T10:00:00Z', '2026-02-30', '15/01/2026']) {
      const errors = await validate(plainToInstance(CreateAssetDto, { ...valid, acquisitionDate }));
      expect(errors.map((e) => e.property)).toEqual(['acquisitionDate']);
    }
    expect(await validate(plainToInstance(CreateAssetDto, valid))).toEqual([]);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de assets (C3, C5, C6, C7, C11, C15)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let service: Record<string, jest.Mock>;
  let doc: any;

  beforeAll(async () => {
    service = {
      create: jest.fn(),
      findAllByUser: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AssetsController],
      providers: [{ provide: AssetsService, useValue: service }],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = USER;
          return true;
        },
      })
      .overrideGuard(TierGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    doc = buildOpenApiDocument(app);
    await app.init();
    http = request(app.getHttpServer());
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service.create.mockResolvedValue(asset());
    service.findAllByUser.mockResolvedValue({ data: [asset()], total: 1, page: 1, limit: 20 });
    service.findOne.mockResolvedValue(asset());
    service.update.mockResolvedValue(asset({ name: 'VALE3' }));
    service.remove.mockResolvedValue(undefined);
  });

  describe('saída', () => {
    it('GET /v1/assets → página { data, total, page, limit }; preço em reais number, sem userId', async () => {
      const res = await http.get('/v1/assets?page=2&limit=5').expect(200);
      expect(service.findAllByUser).toHaveBeenCalledWith(
        USER.id,
        expect.objectContaining({ page: 2, limit: 5 }),
      );
      expect(res.body).toEqual({ data: [EXPECTED], total: 1, page: 1, limit: 20 });
      expect(res.body.data[0]).not.toHaveProperty('userId');
    });

    it('POST → 201 com o mesmo formato; o service recebe o corpo como veio', async () => {
      const res = await http.post('/v1/assets').send(valid).expect(201);
      expect(service.create).toHaveBeenCalledWith(USER.id, valid);
      expect(res.body).toEqual(EXPECTED);
      expect(typeof res.body.averagePrice).toBe('number');
      expect(typeof res.body.currentQuantity).toBe('number');
    });

    it('GET /:id e PATCH → mesmo formato; DELETE → 204', async () => {
      expect((await http.get(`/v1/assets/${ID}`).expect(200)).body).toEqual(EXPECTED);
      const patched = await http.patch(`/v1/assets/${ID}`).send({ name: 'VALE3' }).expect(200);
      expect(service.update).toHaveBeenCalledWith(ID, USER.id, { name: 'VALE3' });
      expect(patched.body).toEqual({ ...EXPECTED, name: 'VALE3' });
      await http.delete(`/v1/assets/${ID}`).expect(204);
      expect(service.remove).toHaveBeenCalledWith(ID, USER.id);
    });

    it('preço com 6 casas (0.000123) sai exato como number', async () => {
      service.findOne.mockResolvedValue(asset({ averagePrice: '0.000123' }));
      const res = await http.get(`/v1/assets/${ID}`).expect(200);
      expect(res.body.averagePrice).toBe(0.000123);
    });
  });

  describe('entrada', () => {
    it('mais de 6 casas, negativo ou acima do teto → 400 VALIDATION_FAILED', async () => {
      for (const over of [
        { averagePrice: 1.0000001 },
        { currentQuantity: 1.0000001 },
        { averagePrice: -1 },
        { currentQuantity: 100_000_000 },
        { averagePrice: '10' },
      ]) {
        const res = await http
          .post('/v1/assets')
          .send({ ...valid, ...over })
          .expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(service.create).not.toHaveBeenCalled();
    });

    it('acquisitionDate data-hora → 400; userId/status no corpo → 400 (whitelist)', async () => {
      await http
        .post('/v1/assets')
        .send({ ...valid, acquisitionDate: '2026-01-15T10:00:00Z' })
        .expect(400);
      await http
        .post('/v1/assets')
        .send({ ...valid, userId: 'x' })
        .expect(400);
      await http
        .post('/v1/assets')
        .send({ ...valid, status: 'sold' })
        .expect(400);
      expect(service.create).not.toHaveBeenCalled();
    });

    it('PATCH com null → 400 VALIDATION_FAILED (nunca 500)', async () => {
      for (const field of Object.keys(valid)) {
        const res = await http
          .patch(`/v1/assets/${ID}`)
          .send({ [field]: null })
          .expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(service.update).not.toHaveBeenCalled();
    });

    it('id não-UUID e paginação inválida → 400', async () => {
      await http.get('/v1/assets/abc').expect(400);
      await http.get('/v1/assets?page=0').expect(400);
      await http.get('/v1/assets?limit=101').expect(400);
      expect(service.findAllByUser).not.toHaveBeenCalled();
    });
  });

  describe('Swagger', () => {
    const op = (path: string, method: string) => doc.paths[path][method];

    it('toda rota tem summary e todo erro usa ApiErrorResponseDto com description', () => {
      const ops = Object.entries(doc.paths as Record<string, Record<string, any>>)
        .filter(([p]) => p.startsWith('/v1/assets'))
        .flatMap(([, methods]) => Object.values(methods));
      expect(ops).toHaveLength(5);
      for (const o of ops) {
        expect(o.summary).toMatch(/\S/);
        for (const [status, res] of Object.entries(o.responses as Record<string, any>)) {
          expect(res.description).toMatch(/\S/);
          if (Number(status) >= 400) {
            expect(res.content['application/json'].schema.$ref).toBe(ERROR_REF);
          }
        }
      }
    });

    it.each([
      ['/v1/assets', 'post', ['201', '400', '403']],
      ['/v1/assets', 'get', ['200', '400', '403']],
      ['/v1/assets/{id}', 'get', ['200', '400', '403', '404']],
      ['/v1/assets/{id}', 'patch', ['200', '400', '403', '404']],
      ['/v1/assets/{id}', 'delete', ['204', '400', '403', '404']],
    ])('%s %s documenta %p', (path, method, statuses) => {
      expect(Object.keys(op(path, method).responses).sort()).toEqual(
        [...statuses, '401', '503'].sort(),
      );
    });

    it('403 cita ACCESS_DENIED e PLAN_REQUIRED; 404 cita ASSET_NOT_FOUND', () => {
      const get = op('/v1/assets/{id}', 'get').responses;
      expect(get['403'].description).toContain('ACCESS_DENIED');
      expect(get['403'].description).toContain('PLAN_REQUIRED');
      expect(get['404'].description).toContain('ASSET_NOT_FOUND');
    });

    it('DELETE descreve soft delete (marca como vendido, não apaga)', () => {
      const del = op('/v1/assets/{id}', 'delete');
      expect(JSON.stringify(del)).toMatch(/sold/);
      expect(del.responses['204'].description).toMatch(/vendido/i);
    });

    it('lista usa o envelope paginado genérico com page/limit na query', () => {
      const get = op('/v1/assets', 'get');
      const schema = get.responses['200'].content['application/json'].schema;
      expect(JSON.stringify(schema)).toContain('PaginatedResponseDto');
      expect(JSON.stringify(schema)).toContain('AssetResponseDto');
      expect((get.parameters as any[]).map((p) => p.name)).toEqual(
        expect.arrayContaining(['page', 'limit']),
      );
    });

    it('AssetResponseDto: number (C15), acquisitionDate date, sem userId, enums nomeados', () => {
      const schema = doc.components.schemas.AssetResponseDto;
      expect(schema.properties.averagePrice.type).toBe('number');
      expect(schema.properties.averagePrice.description).toContain('reais');
      expect(schema.properties.averagePrice.description).toContain('6 casas');
      expect(schema.properties.currentQuantity.type).toBe('number');
      expect(schema.properties.acquisitionDate).toMatchObject({ type: 'string', format: 'date' });
      expect(schema.properties).not.toHaveProperty('userId');
      expect(schema.properties.type.$ref).toBe('#/components/schemas/AssetType');
      expect(schema.properties.status.$ref).toBe('#/components/schemas/AssetStatus');
      expect(schema.required).toEqual(
        expect.arrayContaining(['averagePrice', 'currentQuantity', 'acquisitionDate']),
      );
    });

    it('CreateAssetDto: type com enumName e acquisitionDate date', () => {
      const schema = doc.components.schemas.CreateAssetDto;
      expect(schema.properties.type.$ref).toBe('#/components/schemas/AssetType');
      expect(schema.properties.acquisitionDate.format).toBe('date');
      expect(schema.properties.averagePrice.description).toContain('reais');
    });
  });
});
