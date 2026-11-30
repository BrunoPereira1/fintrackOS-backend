import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { configureApp } from '../app.setup';
import { buildOpenApiDocument } from '../config/swagger.config';
import { AuthGuard } from '../auth/guards/auth.guard';
import { TierGuard } from '../auth/guards/tier.guard';
import { Plan } from '../users/enums/plan.enum';
import { CardsController } from './cards.controller';
import { CardInvoicesController } from './card-invoices.controller';
import { CardsService } from './cards.service';
import { CardInvoicesService } from './card-invoices.service';

const USER = { id: 'user-uuid-1', plan: Plan.PREMIUM };
const CARD_ID = '6f1c7a52-3b0e-4c1e-9a55-0d8a2b7e9f10';
const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de cartões e faturas (C3, C5, C11)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let cards: Record<string, jest.Mock>;
  let cardInvoices: Record<string, jest.Mock>;
  let doc: any;

  beforeAll(async () => {
    cards = {
      create: jest.fn().mockResolvedValue({ id: CARD_ID }),
      update: jest.fn().mockResolvedValue({ id: CARD_ID }),
    };
    cardInvoices = {
      addPayment: jest.fn().mockResolvedValue({ id: 'p1' }),
      addCharge: jest.fn().mockResolvedValue({ id: 'c1' }),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [CardsController, CardInvoicesController],
      providers: [
        { provide: CardsService, useValue: cards },
        { provide: CardInvoicesService, useValue: cardInvoices },
      ],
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

  beforeEach(() => jest.clearAllMocks());

  describe('entrada em centavos inteiros', () => {
    const card = { name: 'Nu', brand: 'visa', closingDay: 10, dueDay: 17 };

    it('POST /v1/cards com creditLimitCents inteiro → 201 e o service recebe centavos', async () => {
      await http
        .post('/v1/cards')
        .send({ ...card, creditLimitCents: 500000 })
        .expect(201);
      expect(cards.create).toHaveBeenCalledWith(USER.id, { ...card, creditLimitCents: 500000 });
    });

    it('creditLimitCents em reais (5000.5) → 400 VALIDATION_FAILED, nada gravado', async () => {
      const res = await http
        .post('/v1/cards')
        .send({ ...card, creditLimitCents: 5000.5 })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain('creditLimitCents');
      expect(cards.create).not.toHaveBeenCalled();
    });

    it('PATCH com creditLimitCents: null → 400 VALIDATION_FAILED (nunca 500), nada gravado', async () => {
      const res = await http
        .patch(`/v1/cards/${CARD_ID}`)
        .send({ creditLimitCents: null })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain('creditLimitCents');
      expect(cards.update).not.toHaveBeenCalled();
    });

    it('PATCH parcial com creditLimitCents inteiro → 200', async () => {
      await http.patch(`/v1/cards/${CARD_ID}`).send({ creditLimitCents: 0 }).expect(200);
      expect(cards.update).toHaveBeenCalledWith(CARD_ID, USER.id, { creditLimitCents: 0 });
    });

    it('campo antigo creditLimit (reais) → 400', async () => {
      await http
        .post('/v1/cards')
        .send({ ...card, creditLimit: 5000 })
        .expect(400);
      expect(cards.create).not.toHaveBeenCalled();
    });

    it('pagamento: amountCents inteiro → 201; 12.5 ou campo amount → 400', async () => {
      const url = `/v1/cards/${CARD_ID}/invoices/2026-03/payments`;
      await http.post(url).send({ amountCents: 1250, paidOn: '2026-03-15' }).expect(201);
      expect(cardInvoices.addPayment).toHaveBeenCalledWith(CARD_ID, USER.id, '2026-03', {
        amountCents: 1250,
        paidOn: '2026-03-15',
      });

      const half = await http.post(url).send({ amountCents: 12.5 }).expect(400);
      expect(half.body.code).toBe('VALIDATION_FAILED');
      await http.post(url).send({ amount: 10 }).expect(400);
      expect(cardInvoices.addPayment).toHaveBeenCalledTimes(1);
    });

    it('encargo: amountCents inteiro → 201; 0 → 400', async () => {
      const url = `/v1/cards/${CARD_ID}/invoices/2026-03/charges`;
      await http.post(url).send({ amountCents: 3712, description: 'IOF' }).expect(201);
      await http.post(url).send({ amountCents: 0 }).expect(400);
      expect(cardInvoices.addCharge).toHaveBeenCalledTimes(1);
    });
  });

  describe('Swagger', () => {
    const op = (path: string, method: string) => doc.paths[path][method];
    const cardPaths = () =>
      Object.entries(doc.paths as Record<string, Record<string, any>>).filter(([p]) =>
        p.startsWith('/v1/cards'),
      );

    it('toda rota tem summary e todo erro documentado usa ApiErrorResponseDto com description', () => {
      const ops = cardPaths().flatMap(([, methods]) => Object.values(methods));
      expect(ops).toHaveLength(10);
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
      ['/v1/cards', 'post', ['201', '400', '403']],
      ['/v1/cards', 'get', ['200', '400']],
      ['/v1/cards/{id}', 'get', ['200', '400', '403', '404']],
      ['/v1/cards/{id}', 'patch', ['200', '400', '403', '404', '409']],
      ['/v1/cards/{id}', 'delete', ['204', '400', '403', '404', '409']],
      ['/v1/cards/{id}/restore', 'post', ['200', '400', '403', '404', '409']],
      [
        '/v1/cards/{cardId}/invoices/{month}/payments',
        'post',
        ['201', '400', '403', '404', '409', '422'],
      ],
      [
        '/v1/cards/{cardId}/invoices/{month}/payments/{id}',
        'delete',
        ['204', '400', '403', '404', '409'],
      ],
      [
        '/v1/cards/{cardId}/invoices/{month}/charges',
        'post',
        ['201', '400', '403', '404', '409', '422'],
      ],
      [
        '/v1/cards/{cardId}/invoices/{month}/charges/{id}',
        'delete',
        ['204', '400', '403', '404', '409'],
      ],
    ])('%s %s documenta %p', (path, method, statuses) => {
      // 401 e 503 AUTH_PROVIDER_UNAVAILABLE (AuthGuard) valem para todas as rotas da classe
      expect(Object.keys(op(path, method).responses).sort()).toEqual(
        [...statuses, '401', '503'].sort(),
      );
    });

    it('204 com description', () => {
      for (const [path, method] of [
        ['/v1/cards/{id}', 'delete'],
        ['/v1/cards/{cardId}/invoices/{month}/payments/{id}', 'delete'],
        ['/v1/cards/{cardId}/invoices/{month}/charges/{id}', 'delete'],
      ]) {
        expect(op(path, method).responses['204'].description).toMatch(/\S/);
      }
    });

    it('422 e 400 de pagamento citam INVOICE_NOT_ACCEPTING_ENTRIES e PAYMENT_DATE_IN_FUTURE', () => {
      const res = op('/v1/cards/{cardId}/invoices/{month}/payments', 'post').responses;
      expect(res['422'].description).toContain('INVOICE_NOT_ACCEPTING_ENTRIES');
      expect(res['400'].description).toContain('PAYMENT_DATE_IN_FUTURE');
      expect(res['409'].description).toContain('CONCURRENT_UPDATE');
    });

    it('CardResponseDto: centavos inteiros, nulos explícitos, enum nomeado, sem userId', () => {
      const s = doc.components.schemas.CardResponseDto;
      expect(Object.keys(s.properties).sort()).toEqual(
        [
          'id',
          'name',
          'brand',
          'closingDay',
          'dueDay',
          'creditLimitCents',
          'archivedAt',
          'outstandingCents',
          'creditCents',
          'availableLimitCents',
          'createdAt',
          'updatedAt',
        ].sort(),
      );
      for (const f of [
        'creditLimitCents',
        'outstandingCents',
        'creditCents',
        'availableLimitCents',
      ]) {
        expect(s.properties[f].type).toBe('integer');
      }
      expect(s.properties.availableLimitCents.nullable).toBe(true);
      expect(s.properties.archivedAt.nullable).toBe(true);
      expect(s.properties.brand.$ref ?? s.properties.brand.allOf?.[0]?.$ref).toBe(
        '#/components/schemas/CardBrand',
      );
    });

    it('entradas e respostas de fatura em centavos', () => {
      const { schemas } = doc.components;
      expect(schemas.CreateCardDto.properties.creditLimitCents).toMatchObject({
        type: 'integer',
        minimum: 0,
      });
      expect(schemas.CreateCardDto.properties).not.toHaveProperty('creditLimit');
      for (const name of [
        'CreateInvoicePaymentDto',
        'CreateInvoiceChargeDto',
        'InvoicePaymentResponseDto',
        'InvoiceChargeResponseDto',
      ]) {
        expect(schemas[name].properties.amountCents.type).toBe('integer');
        expect(schemas[name].properties).not.toHaveProperty('amount');
      }
      expect(schemas.CreateInvoicePaymentDto.required).toEqual(['amountCents']);
      expect(schemas.InvoicePaymentResponseDto.properties.paidOn).toMatchObject({
        nullable: true,
        format: 'date',
      });
    });
  });
});
