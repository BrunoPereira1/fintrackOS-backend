import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { configureApp } from '../app.setup';
import { buildOpenApiDocument } from '../config/swagger.config';
import { AuthGuard } from '../auth/guards/auth.guard';
import { Plan } from '../users/enums/plan.enum';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

const CARD_ID = '6f1c7a52-3b0e-4c1e-9a55-0d8a2b7e9f10';
const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de relatórios (C3, C5, C8, C9, C11)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let service: Record<string, jest.Mock>;
  let doc: any;
  // TierGuard real: o plano do usuário decide o 403 PLAN_REQUIRED de receivables
  const user = { id: 'user-uuid-1', plan: Plan.PREMIUM };

  beforeAll(async () => {
    service = {
      getInvoice: jest.fn(),
      getMonthlySummary: jest.fn(),
      getReceivables: jest.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [ReportsController],
      providers: [{ provide: ReportsService, useValue: service }],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = user;
          return true;
        },
      })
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
    user.plan = Plan.PREMIUM;
  });

  describe('HTTP', () => {
    it('fatura: devolve o que o service monta (centavos) e repassa userId, cardId e mês', async () => {
      const invoice = { cardId: CARD_ID, amountDueCents: 28990 };
      service.getInvoice.mockResolvedValue(invoice);
      const res = await http.get(`/v1/reports/cards/${CARD_ID}/invoices/2026-03`).expect(200);
      expect(res.body).toEqual(invoice);
      expect(service.getInvoice).toHaveBeenCalledWith(user.id, CARD_ID, '2026-03');
    });

    it.each([
      [`/v1/reports/cards/${CARD_ID}/invoices/2026-13`, 'month'],
      [`/v1/reports/cards/${CARD_ID}/invoices/2026-3`, 'month'],
      ['/v1/reports/cards/nao-uuid/invoices/2026-03', 'cardId'],
      ['/v1/reports/monthly-summary/03-2026', 'month'],
      ['/v1/reports/receivables?status=late', 'status'],
      ['/v1/reports/receivables?contactId=nao-uuid', 'contactId'],
    ])('%s → 400 VALIDATION_FAILED em %s, service não chamado', async (url, field) => {
      const res = await http.get(url).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(field);
      expect(service.getInvoice).not.toHaveBeenCalled();
      expect(service.getMonthlySummary).not.toHaveBeenCalled();
      expect(service.getReceivables).not.toHaveBeenCalled();
    });

    it.each([Plan.BASIC, Plan.INTERMEDIATE])(
      'resumo mensal vale para %s (receivablesPendingCents null vem do service)',
      async (plan) => {
        user.plan = plan;
        service.getMonthlySummary.mockResolvedValue({ receivablesPendingCents: null });
        const res = await http.get('/v1/reports/monthly-summary/2026-03').expect(200);
        expect(res.body).toEqual({ receivablesPendingCents: null });
        expect(service.getMonthlySummary).toHaveBeenCalledWith(user.id, plan, '2026-03');
      },
    );

    it.each([Plan.BASIC, Plan.INTERMEDIATE])(
      'receivables com %s → 403 PLAN_REQUIRED com details.requiredPlan premium',
      async (plan) => {
        user.plan = plan;
        const res = await http.get('/v1/reports/receivables').expect(403);
        expect(res.body).toMatchObject({
          code: 'PLAN_REQUIRED',
          details: { requiredPlan: Plan.PREMIUM },
        });
        expect(service.getReceivables).not.toHaveBeenCalled();
      },
    );

    it('receivables premium: status padrão pending', async () => {
      const body = { totals: { pendingCents: 0, paidCents: 0 }, contacts: [] };
      service.getReceivables.mockResolvedValue(body);
      const res = await http.get('/v1/reports/receivables').expect(200);
      expect(res.body).toEqual(body);
      expect(service.getReceivables).toHaveBeenCalledWith(
        user.id,
        expect.objectContaining({ status: 'pending' }),
      );
    });

    it('rota sem /v1 → 404', async () => {
      await http.get('/reports/monthly-summary/2026-03').expect(404);
    });
  });

  describe('Swagger', () => {
    const op = (path: string, method: string) => doc.paths[path][method];
    const schema = (name: string) => doc.components.schemas[name];

    it('toda rota tem summary e todo erro documentado usa ApiErrorResponseDto com description', () => {
      const ops = Object.entries(doc.paths as Record<string, Record<string, any>>)
        .filter(([p]) => p.startsWith('/v1/reports'))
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
      ['/v1/reports/cards/{cardId}/invoices/{month}', ['200', '400', '403', '404']],
      ['/v1/reports/monthly-summary/{month}', ['200', '400']],
      ['/v1/reports/receivables', ['200', '400', '403']],
    ])('%s documenta %p (+401, +503)', (path, statuses) => {
      expect(Object.keys(op(path, 'get').responses).sort()).toEqual(
        [...statuses, '401', '503'].sort(),
      );
    });

    it('descrições dos erros citam os codes', () => {
      const invoice = op('/v1/reports/cards/{cardId}/invoices/{month}', 'get').responses;
      expect(invoice['400'].description).toContain('VALIDATION_FAILED');
      expect(invoice['403'].description).toContain('ACCESS_DENIED');
      expect(invoice['404'].description).toContain('CARD_NOT_FOUND');
      const receivables = op('/v1/reports/receivables', 'get').responses;
      expect(receivables['403'].description).toContain('PLAN_REQUIRED');
      expect(receivables['403'].description).toContain('details.requiredPlan');
    });

    it('todo campo ...Cents dos relatórios é inteiro e nenhum campo de dinheiro em reais sobra', () => {
      const names = [
        'InvoiceResponseDto',
        'InvoiceItemDto',
        'InvoiceChargeItemDto',
        'InvoicePaymentItemDto',
        'MonthlySummaryResponseDto',
        'SummaryTotalsDto',
        'SummaryInstallmentsDto',
        'CategoryAmountDto',
        'CardAmountDto',
        'PaymentMethodAmountDto',
        'ReceivablesResponseDto',
        'ReceivablesTotalsDto',
        'ReceivableContactDto',
        'ReceivableSplitDto',
      ];
      const reais = [
        'amount',
        'coveredAmount',
        'remainingAmount',
        'previousBalance',
        'installmentsTotal',
        'chargesTotal',
        'paymentsTotal',
        'remaining',
        'amountDue',
        'spent',
        'cardInstallments',
        'cardCharges',
        'upfront',
        'paid',
        'pending',
        'overdue',
        'paidInMonth',
        'receivablesPending',
      ];
      for (const name of names) {
        const props = schema(name).properties as Record<string, any>;
        for (const [key, p] of Object.entries(props)) {
          if (key.endsWith('Cents'))
            expect({ name, key, type: p.type }).toMatchObject({ type: 'integer' });
        }
        for (const old of reais) expect({ name, has: old in props }).toEqual({ name, has: false });
      }
    });

    it('fatura: campos em centavos e enums nomeados', () => {
      expect(Object.keys(schema('InvoiceResponseDto').properties).sort()).toEqual(
        [
          'cardId',
          'cardName',
          'month',
          'closingDate',
          'dueDate',
          'status',
          'previousBalanceCents',
          'installmentsTotalCents',
          'chargesTotalCents',
          'paymentsTotalCents',
          'coveredAmountCents',
          'remainingCents',
          'amountDueCents',
          'items',
          'charges',
          'payments',
        ].sort(),
      );
      for (const n of ['InvoiceItemDto', 'InvoiceChargeItemDto']) {
        const props = schema(n).properties;
        for (const f of ['amountCents', 'coveredAmountCents', 'remainingAmountCents']) {
          expect(props[f].type).toBe('integer');
        }
        expect(props.status.$ref ?? props.status.allOf?.[0]?.$ref).toBe(
          '#/components/schemas/LedgerInstallmentStatus',
        );
      }
      const status = schema('InvoiceResponseDto').properties.status;
      expect(status.$ref ?? status.allOf?.[0]?.$ref).toBe(
        '#/components/schemas/LedgerInvoiceStatus',
      );
      expect(schema('InvoicePaymentItemDto').properties.amountCents.type).toBe('integer');
      expect(schema('InvoicePaymentItemDto').properties.paidOn.nullable).toBe(true);
      expect(schema('InvoiceItemDto').properties.category.nullable).toBe(true);
    });

    it('resumo: totais, parcelas e quebras em centavos; nulos explícitos', () => {
      expect(Object.keys(schema('MonthlySummaryResponseDto').properties).sort()).toEqual(
        [
          'month',
          'totals',
          'installments',
          'paidInMonthCents',
          'byCategory',
          'byCard',
          'byPaymentMethod',
          'receivablesPendingCents',
        ].sort(),
      );
      expect(Object.keys(schema('SummaryTotalsDto').properties).sort()).toEqual(
        ['spentCents', 'cardInstallmentsCents', 'cardChargesCents', 'upfrontCents'].sort(),
      );
      expect(Object.keys(schema('SummaryInstallmentsDto').properties).sort()).toEqual(
        ['paidCents', 'pendingCents', 'overdueCents'].sort(),
      );
      expect(schema('MonthlySummaryResponseDto').properties.receivablesPendingCents).toMatchObject({
        type: 'integer',
        nullable: true,
      });
      expect(schema('CategoryAmountDto').properties.category.nullable).toBe(true);
      expect(schema('CardAmountDto').properties.cardId.nullable).toBe(true);
      expect(schema('CardAmountDto').properties.cardName.nullable).toBe(true);
      // OpenAPI 3.0 ignora irmãos de $ref: enum anulável sai como allOf + nullable
      const pm = schema('PaymentMethodAmountDto').properties.paymentMethod;
      expect(pm).toMatchObject({
        nullable: true,
        allOf: [{ $ref: '#/components/schemas/PaymentMethod' }],
      });
      expect(pm).not.toHaveProperty('$ref');
      expect(schema('PaymentMethod').enum).toEqual(expect.arrayContaining(['pix', 'cash']));
    });

    it('nenhuma propriedade dos relatórios tem $ref com irmãos (nullable vai em allOf)', () => {
      for (const [name, s] of Object.entries(doc.components.schemas as Record<string, any>)) {
        for (const [key, p] of Object.entries((s.properties ?? {}) as Record<string, any>)) {
          if (p.$ref)
            expect({ name, key, keys: Object.keys(p) }).toEqual({ name, key, keys: ['$ref'] });
        }
      }
    });

    it('regras dos enums ($ref descarta a description da propriedade) ficam na operação', () => {
      const invoice = op('/v1/reports/cards/{cardId}/invoices/{month}', 'get').description;
      expect(invoice).toContain('paid → open → closed → partially_paid → unpaid');
      expect(invoice).toContain('totalmente coberto pelos pagamentos (FIFO)');
      expect(invoice).toMatch(
        /overdue = não totalmente coberto e vencimento da fatura antes de hoje/,
      );
      const summary = op('/v1/reports/monthly-summary/{month}', 'get').description;
      expect(summary).toContain('paymentMethod null = forma não informada (legado)');
    });

    it('contadores são inteiros', () => {
      const progress = schema('InstallmentProgressDto').properties;
      for (const f of ['total', 'paid', 'remaining']) expect(progress[f].type).toBe('integer');
      expect(schema('ReceivableContactDto').properties.pendingCount.type).toBe('integer');
      const item = schema('InvoiceItemDto').properties;
      expect(item.number.type).toBe('integer');
      expect(item.totalInstallments).toMatchObject({ type: 'integer', nullable: true });
    });

    it('datas e instantes declaram format (date / date-time)', () => {
      expect(schema('ReceivableContactDto').properties.oldestPendingDate).toMatchObject({
        type: 'string',
        format: 'date',
        nullable: true,
      });
      expect(schema('InstallmentProgressDto').properties.nextDueDate).toMatchObject({
        type: 'string',
        format: 'date',
        nullable: true,
      });
      expect(schema('ReceivableSplitDto').properties.paidAt).toMatchObject({
        type: 'string',
        format: 'date-time',
        nullable: true,
      });
      expect(schema('InvoiceChargeItemDto').properties.createdAt).toMatchObject({
        type: 'string',
        format: 'date-time',
      });
      // Nenhuma propriedade string com cara de data fica sem format nos relatórios
      const names = Object.keys(doc.components.schemas).filter((n) =>
        /^(Invoice|Summary|MonthlySummary|Receivable|InstallmentProgress)/.test(n),
      );
      for (const name of names) {
        for (const [key, p] of Object.entries(
          (schema(name).properties ?? {}) as Record<string, any>,
        )) {
          if (p.type === 'string' && /(Date|At)$|^date$/.test(key)) {
            expect({ field: `${name}.${key}`, format: p.format }).toEqual({
              field: `${name}.${key}`,
              format: expect.stringMatching(/^date(-time)?$/),
            });
          }
        }
      }
    });

    it('recebíveis: totais e somas por contato em centavos; status nomeado', () => {
      expect(Object.keys(schema('ReceivablesTotalsDto').properties).sort()).toEqual(
        ['paidCents', 'pendingCents'].sort(),
      );
      const contact = schema('ReceivableContactDto').properties;
      expect(contact.pendingCents.type).toBe('integer');
      expect(contact.paidCents.type).toBe('integer');
      const split = schema('ReceivableSplitDto').properties;
      expect(split.amountCents.type).toBe('integer');
      expect(split.status.$ref ?? split.status.allOf?.[0]?.$ref).toBe(
        '#/components/schemas/SplitStatus',
      );
      expect(split.installments.nullable).toBe(true);
    });
  });
});
