import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { configureApp } from '../app.setup';
import { buildOpenApiDocument } from '../config/swagger.config';
import { AuthGuard } from '../auth/guards/auth.guard';
import { TierGuard } from '../auth/guards/tier.guard';
import { Plan } from '../users/enums/plan.enum';
import { InstallmentsController } from './installments.controller';
import { InstallmentsService } from './installments.service';
import { InstallmentView } from './installment.mapper';

const USER = { id: 'user-uuid-1', plan: Plan.INTERMEDIATE };
const ID = '6f1c7a52-3b0e-4c1e-9a55-0d8a2b7e9f10';
const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';

// Visão do service: reais (cálculo inalterado); o controller converte para centavos
const view = (over: Partial<InstallmentView> = {}): InstallmentView => ({
  id: ID,
  number: 2,
  totalInstallments: 10,
  amount: 120.5,
  dueDate: '2026-03-17',
  closingDate: '2026-03-10',
  transactionId: 'tx-1',
  cardId: 'card-1',
  status: 'pending',
  coveredAmount: 100,
  remainingAmount: 20.5,
  ...over,
});

const EXPECTED = {
  id: ID,
  number: 2,
  totalInstallments: 10,
  amountCents: 12050,
  dueDate: '2026-03-17',
  closingDate: '2026-03-10',
  transactionId: 'tx-1',
  cardId: 'card-1',
  status: 'pending',
  coveredAmountCents: 10000,
  remainingAmountCents: 2050,
};

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de parcelas (C3, C5, C6, C7, C11)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let service: Record<string, jest.Mock>;
  let doc: any;

  beforeAll(async () => {
    service = { findAll: jest.fn(), findOne: jest.fn(), update: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      controllers: [InstallmentsController],
      providers: [{ provide: InstallmentsService, useValue: service }],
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
    service.findAll.mockResolvedValue({ data: [view()], total: 1, page: 1, limit: 20 });
    service.findOne.mockResolvedValue(view());
    service.update.mockResolvedValue(view({ cardId: null, status: 'paid' }));
  });

  describe('saída', () => {
    it('GET /v1/installments → página com centavos, sem campos em reais nem userId', async () => {
      const res = await http.get('/v1/installments').expect(200);
      expect(res.body).toEqual({ data: [EXPECTED], total: 1, page: 1, limit: 20 });
    });

    it('GET /v1/installments/:id → centavos; órfã com cardId null presente', async () => {
      expect((await http.get(`/v1/installments/${ID}`).expect(200)).body).toEqual(EXPECTED);
      service.findOne.mockResolvedValue(view({ cardId: null }));
      const res = await http.get(`/v1/installments/${ID}`).expect(200);
      expect(res.body).toHaveProperty('cardId', null);
      for (const old of ['amount', 'coveredAmount', 'remainingAmount', 'userId']) {
        expect(res.body).not.toHaveProperty(old);
      }
    });

    it('PATCH → 200 com o mesmo formato em centavos', async () => {
      const res = await http.patch(`/v1/installments/${ID}`).send({ status: 'paid' }).expect(200);
      expect(service.update).toHaveBeenCalledWith(ID, USER.id, { status: 'paid' });
      expect(res.body).toMatchObject({ ...EXPECTED, cardId: null, status: 'paid' });
      expect(res.body).not.toHaveProperty('amount');
    });
  });

  describe('entrada', () => {
    it('query dateFrom/dateTo só YYYY-MM-DD estrito (divergência 10)', async () => {
      await http.get('/v1/installments?dateFrom=2026-03-01&dateTo=2026-03-31').expect(200);
      for (const q of ['dateFrom=2026-03-01T10:00:00Z', 'dateTo=2026-02-30', 'dateFrom=20260301']) {
        const res = await http.get(`/v1/installments?${q}`).expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(service.findAll).toHaveBeenCalledTimes(1);
    });

    it('PATCH: status null ou ausente → 400 VALIDATION_FAILED (nunca 500)', async () => {
      for (const body of [{ status: null }, {}, { status: 'bogus' }]) {
        const res = await http.patch(`/v1/installments/${ID}`).send(body).expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(service.update).not.toHaveBeenCalled();
    });

    it('id não-UUID → 400', async () => {
      await http.get('/v1/installments/abc').expect(400);
    });
  });

  describe('Swagger', () => {
    const op = (path: string, method: string) => doc.paths[path][method];

    it('toda rota tem summary e todo erro usa ApiErrorResponseDto com description', () => {
      const ops = Object.entries(doc.paths as Record<string, Record<string, any>>)
        .filter(([p]) => p.startsWith('/v1/installments'))
        .flatMap(([, methods]) => Object.values(methods));
      expect(ops).toHaveLength(3);
      for (const o of ops) {
        expect(o.summary).toMatch(/\S/);
        for (const [status, res] of Object.entries(o.responses as Record<string, any>)) {
          if (Number(status) >= 400) {
            expect(res.content['application/json'].schema.$ref).toBe(ERROR_REF);
            expect(res.description).toMatch(/\S/);
          }
        }
      }
    });

    it.each([
      ['/v1/installments', 'get', ['200', '400']],
      ['/v1/installments/{id}', 'get', ['200', '400', '404']],
      ['/v1/installments/{id}', 'patch', ['200', '400', '404', '422']],
    ])('%s %s documenta %p', (path, method, statuses) => {
      expect(Object.keys(op(path, method).responses).sort()).toEqual(
        [...statuses, '401', '503'].sort(),
      );
    });

    it('regra do status derivado ($ref descarta a description da propriedade) fica na operação', () => {
      for (const [path, method] of [
        ['/v1/installments', 'get'],
        ['/v1/installments/{id}', 'get'],
        ['/v1/installments/{id}', 'patch'],
      ]) {
        const description = op(path, method).description as string;
        expect(description).toContain('status');
        expect(description).toContain('paid = totalmente coberta');
        expect(description).toContain('overdue');
      }
    });

    it('422 do PATCH cita o code; lista usa o envelope paginado genérico', () => {
      expect(op('/v1/installments/{id}', 'patch').responses['422'].description).toContain(
        'CARD_INSTALLMENT_PAID_VIA_INVOICE',
      );
      const schema = op('/v1/installments', 'get').responses['200'].content['application/json']
        .schema;
      expect(JSON.stringify(schema)).toContain('PaginatedResponseDto');
      expect(JSON.stringify(schema)).toContain('InstallmentResponseDto');
      expect(doc.components.schemas.PaginatedInstallmentsResponseDto).toBeUndefined();
    });

    it('InstallmentResponseDto: centavos inteiros, sem userId, cardId nullable, enums nomeados', () => {
      const schema = doc.components.schemas.InstallmentResponseDto;
      for (const f of ['amountCents', 'coveredAmountCents', 'remainingAmountCents']) {
        expect(schema.properties[f].type).toBe('integer');
        expect(schema.required).toContain(f);
      }
      for (const old of ['amount', 'coveredAmount', 'remainingAmount', 'userId']) {
        expect(schema.properties).not.toHaveProperty(old);
      }
      expect(schema.properties.cardId.nullable).toBe(true);
      expect(schema.required).toContain('cardId');
      expect(schema.properties.dueDate.format).toBe('date');
      expect(schema.properties.status.$ref).toBe('#/components/schemas/LedgerInstallmentStatus');
      expect(doc.components.schemas.InstallmentStatus).toBeDefined();
    });
  });
});
