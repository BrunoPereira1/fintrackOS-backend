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
import { SplitsController } from './splits.controller';
import { SplitsService } from './splits.service';
import { CostSplit, SplitStatus } from './entities/cost-split.entity';
import { QuerySplitsDto } from './dto/query-splits.dto';
import { UpdateSplitDto } from './dto/update-split.dto';

const USER = { id: 'user-uuid-1', plan: Plan.PREMIUM };
const ID = '6f1c7a52-3b0e-4c1e-9a55-0d8a2b7e9f10';
const TX_ID = '2b0d1c1e-8f1a-4c39-9d6e-0e0f7c2a9b11';
const CONTACT_ID = '0b6c1a52-3a9e-4c55-8f0e-2f1f5a3e9c11';
const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';

const split = (over: Partial<CostSplit> = {}): CostSplit =>
  ({
    id: ID,
    contactId: CONTACT_ID,
    contact: {
      id: CONTACT_ID,
      name: 'Ana',
      email: 'ana@x.com',
      phone: '+5581999999999',
      userId: USER.id,
    },
    assignedAmount: '12.34',
    status: SplitStatus.PENDING,
    paidAt: null,
    transactionId: TX_ID,
    itemId: null,
    ...over,
  }) as unknown as CostSplit;

const EXPECTED = {
  id: ID,
  contactId: CONTACT_ID,
  contact: { id: CONTACT_ID, name: 'Ana', email: 'ana@x.com' },
  assignedAmountCents: 1234,
  status: 'pending',
  paidAt: null,
  transactionId: TX_ID,
  itemId: null,
};

describe('QuerySplitsDto', () => {
  it('exige transactionId (antes, ausente virava 500 na query)', async () => {
    const errors = await validate(plainToInstance(QuerySplitsDto, {}));
    expect(errors.map((e) => e.property)).toEqual(['transactionId']);
  });

  it('aceita UUID e herda page/limit padrão da paginação', async () => {
    const dto = plainToInstance(QuerySplitsDto, { transactionId: TX_ID });
    expect(await validate(dto)).toEqual([]);
    expect(dto).toMatchObject({ page: 1, limit: 20 });
  });

  it('rejeita page/limit inválidos', async () => {
    const errors = await validate(
      plainToInstance(QuerySplitsDto, { transactionId: TX_ID, page: '0', limit: '101' }),
    );
    expect(errors.map((e) => e.property).sort()).toEqual(['limit', 'page']);
  });
});

describe('UpdateSplitDto', () => {
  it('status null ou ausente é inválido (nunca 500)', async () => {
    for (const body of [{ status: null }, {}, { status: 'bogus' }]) {
      const errors = await validate(plainToInstance(UpdateSplitDto, body));
      expect(errors.map((e) => e.property)).toEqual(['status']);
    }
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de splits (C3, C5, C6, C7, C11)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let service: Record<string, jest.Mock>;
  let doc: any;

  beforeAll(async () => {
    service = {
      create: jest.fn(),
      findAllByTransaction: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [SplitsController],
      providers: [{ provide: SplitsService, useValue: service }],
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
    service.create.mockResolvedValue(split());
    service.findAllByTransaction.mockResolvedValue({
      data: [split()],
      total: 1,
      page: 1,
      limit: 20,
    });
    service.findOne.mockResolvedValue(split());
    service.update.mockResolvedValue(split({ status: SplitStatus.PAID }));
    service.remove.mockResolvedValue(undefined);
  });

  describe('saída', () => {
    it('GET /v1/splits?transactionId= → página com centavos, contato resumido, sem userId/phone', async () => {
      const res = await http.get(`/v1/splits?transactionId=${TX_ID}&page=2&limit=5`).expect(200);
      expect(service.findAllByTransaction).toHaveBeenCalledWith(
        TX_ID,
        USER.id,
        expect.objectContaining({ page: 2, limit: 5 }),
      );
      expect(res.body).toEqual({ data: [EXPECTED], total: 1, page: 1, limit: 20 });
    });

    it('POST /v1/splits → 201 com centavos; o service recebe o corpo em centavos', async () => {
      const body = { contactId: CONTACT_ID, transactionId: TX_ID, assignedAmountCents: 1234 };
      const res = await http.post('/v1/splits').send(body).expect(201);
      expect(service.create).toHaveBeenCalledWith(USER.id, body);
      expect(res.body).toEqual(EXPECTED);
      for (const old of ['assignedAmount', 'userId']) {
        expect(res.body).not.toHaveProperty(old);
      }
    });

    it('GET /:id e PATCH → mesmo formato em centavos; DELETE → 204', async () => {
      expect((await http.get(`/v1/splits/${ID}`).expect(200)).body).toEqual(EXPECTED);
      const patched = await http.patch(`/v1/splits/${ID}`).send({ status: 'paid' }).expect(200);
      expect(service.update).toHaveBeenCalledWith(ID, USER.id, { status: 'paid' });
      expect(patched.body).toMatchObject({ ...EXPECTED, status: 'paid' });
      await http.delete(`/v1/splits/${ID}`).expect(204);
      expect(service.remove).toHaveBeenCalledWith(ID, USER.id);
    });
  });

  describe('entrada', () => {
    const valid = { contactId: CONTACT_ID, transactionId: TX_ID, assignedAmountCents: 1000 };

    it('assignedAmountCents decimal (reais no lugar de centavos), zero, negativo ou acima do máximo → 400', async () => {
      for (const assignedAmountCents of [12.5, 0, -1, 1_000_000_000_000, '10', null]) {
        const res = await http
          .post('/v1/splits')
          .send({ ...valid, assignedAmountCents })
          .expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(service.create).not.toHaveBeenCalled();
    });

    it('campo antigo assignedAmount (reais) é rejeitado (whitelist)', async () => {
      const { assignedAmountCents: _omit, ...rest } = valid;
      await http
        .post('/v1/splits')
        .send({ ...rest, assignedAmount: 10 })
        .expect(400);
      await http
        .post('/v1/splits')
        .send({ ...valid, assignedAmount: 10 })
        .expect(400);
      expect(service.create).not.toHaveBeenCalled();
    });

    it('D30: transactionId/contactId/itemId inválidos no corpo → 400 VALIDATION_FAILED', async () => {
      for (const over of [
        { transactionId: 'abc' },
        { contactId: 'abc' },
        { itemId: 'abc' },
        { contactId: undefined },
      ]) {
        const res = await http
          .post('/v1/splits')
          .send({ ...valid, ...over })
          .expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
    });

    it('GET sem transactionId ou inválido, e id não-UUID → 400', async () => {
      await http.get('/v1/splits').expect(400);
      await http.get('/v1/splits?transactionId=abc').expect(400);
      await http.get('/v1/splits/abc').expect(400);
      expect(service.findAllByTransaction).not.toHaveBeenCalled();
    });

    it('PATCH: status null ou ausente → 400 VALIDATION_FAILED (nunca 500)', async () => {
      for (const body of [{ status: null }, {}, { status: 'bogus' }]) {
        const res = await http.patch(`/v1/splits/${ID}`).send(body).expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(service.update).not.toHaveBeenCalled();
    });
  });

  describe('Swagger', () => {
    const op = (path: string, method: string) => doc.paths[path][method];

    it('toda rota tem summary e todo erro usa ApiErrorResponseDto com description', () => {
      const ops = Object.entries(doc.paths as Record<string, Record<string, any>>)
        .filter(([p]) => p.startsWith('/v1/splits'))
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
      ['/v1/splits', 'post', ['201', '400', '403', '409', '422']],
      ['/v1/splits', 'get', ['200', '400']],
      ['/v1/splits/{id}', 'get', ['200', '400', '404']],
      ['/v1/splits/{id}', 'patch', ['200', '400', '404', '409']],
      ['/v1/splits/{id}', 'delete', ['204', '400', '403', '404', '409']],
    ])('%s %s documenta %p', (path, method, statuses) => {
      expect(Object.keys(op(path, method).responses).sort()).toEqual(
        [...statuses, '401', '503'].sort(),
      );
    });

    it('erros citam os codes que o service lança', () => {
      const post = op('/v1/splits', 'post').responses;
      for (const code of ['SPLIT_INVALID_TRANSACTION', 'SPLIT_INVALID_CONTACT']) {
        expect(post['400'].description).toContain(code);
      }
      expect(post['400'].description).toContain('SPLIT_ITEM_NOT_IN_TRANSACTION');
      expect(post['422'].description).toContain('SPLITS_EXCEED_TOTAL');
      expect(post['422'].description).toContain('SPLITS_EXCEED_ITEM');
      expect(post['403'].description).toContain('PLAN_REQUIRED');
      expect(post['409'].description).toContain('CONCURRENT_UPDATE');
      expect(op('/v1/splits/{id}', 'patch').responses['404'].description).toContain(
        'SPLIT_NOT_FOUND',
      );
    });

    it('lista usa o envelope paginado genérico; transactionId obrigatório e page/limit na query', () => {
      const schema = op('/v1/splits', 'get').responses['200'].content['application/json'].schema;
      expect(JSON.stringify(schema)).toContain('PaginatedResponseDto');
      expect(JSON.stringify(schema)).toContain('SplitResponseDto');
      const params = op('/v1/splits', 'get').parameters as any[];
      expect(params.find((p) => p.name === 'transactionId').required).toBe(true);
      expect(params.map((p) => p.name)).toEqual(
        expect.arrayContaining(['transactionId', 'page', 'limit']),
      );
    });

    it('SplitResponseDto: centavos inteiros, sem userId, itemId/paidAt nullable, enum nomeado', () => {
      const schema = doc.components.schemas.SplitResponseDto;
      expect(schema.properties.assignedAmountCents.type).toBe('integer');
      expect(schema.required).toEqual(
        expect.arrayContaining(['assignedAmountCents', 'itemId', 'paidAt', 'contact']),
      );
      for (const old of ['assignedAmount', 'userId']) {
        expect(schema.properties).not.toHaveProperty(old);
      }
      expect(schema.properties.itemId.nullable).toBe(true);
      expect(schema.properties.paidAt.nullable).toBe(true);
      expect(schema.properties.status.$ref).toBe('#/components/schemas/SplitStatus');
      expect(doc.components.schemas.SplitContactDto.properties.email.nullable).toBe(true);
      expect(doc.components.schemas.SplitContactDto.required).toContain('email');
    });

    it('CreateSplitDto: assignedAmountCents inteiro em centavos, obrigatório', () => {
      const schema = doc.components.schemas.CreateSplitDto;
      expect(schema.properties.assignedAmountCents).toMatchObject({
        type: 'integer',
        minimum: 1,
        maximum: 999_999_999_999,
      });
      expect(schema.required).toContain('assignedAmountCents');
      expect(schema.properties).not.toHaveProperty('assignedAmount');
    });
  });
});
