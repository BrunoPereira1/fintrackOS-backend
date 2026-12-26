import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { configureApp } from '../app.setup';
import { buildOpenApiDocument } from '../config/swagger.config';
import { AuthGuard } from '../auth/guards/auth.guard';
import { TierGuard } from '../auth/guards/tier.guard';
import { Plan } from '../users/enums/plan.enum';
import { TransactionsController } from './transactions.controller';
import { TransactionsService } from './transactions.service';
import { PaymentMethod, Transaction, TransactionType } from './entities/transaction.entity';
import { SplitStatus } from '../splits/entities/cost-split.entity';
import { InstallmentStatus } from '../installments/entities/installment.entity';
import { LedgerItemState } from '../invoices/invoice-ledger.calculator';

const USER = { id: 'user-uuid-1', plan: Plan.PREMIUM };
const TX_ID = '6f1c7a52-3b0e-4c1e-9a55-0d8a2b7e9f10';
const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';
const CREATED = new Date('2026-01-01T00:00:00Z');

// Entity como vem do banco: decimal e date em string
const entity = (over: Partial<Transaction> = {}): Transaction =>
  ({
    id: TX_ID,
    description: 'Mercado',
    totalAmount: '250.90',
    date: '2026-04-01',
    type: TransactionType.VARIABLE,
    category: null,
    cardId: null,
    paymentMethod: PaymentMethod.PIX,
    userId: USER.id,
    items: [{ id: 'item-1', name: 'Arroz', quantity: 1, unitPrice: '250.90' }],
    installments: [],
    splits: [],
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  }) as unknown as Transaction;

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de transações (C3, C5, C6, C7, C11)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let service: Record<string, jest.Mock>;
  let doc: any;

  beforeAll(async () => {
    service = {
      create: jest.fn(),
      findAll: jest.fn(),
      findDetail: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [TransactionsController],
      providers: [{ provide: TransactionsService, useValue: service }],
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
    service.create.mockResolvedValue(entity());
    service.update.mockResolvedValue(entity());
    service.remove.mockResolvedValue(undefined);
    service.findDetail.mockResolvedValue({ transaction: entity(), installmentStates: new Map() });
  });

  describe('entrada em centavos inteiros', () => {
    const body = {
      description: 'Mercado',
      totalAmountCents: 25090,
      date: '2026-04-01',
      type: 'variable',
    };

    it('POST com totalAmountCents/unitPriceCents inteiros → 201 e o service recebe centavos', async () => {
      const items = [{ name: 'Arroz', quantity: 2, unitPriceCents: 12545 }];
      const res = await http
        .post('/v1/transactions')
        .send({ ...body, items })
        .expect(201);
      expect(service.create).toHaveBeenCalledWith(USER.id, USER.plan, { ...body, items });
      expect(res.body.totalAmountCents).toBe(25090);
    });

    it('totalAmountCents em reais (12.5) → 400 VALIDATION_FAILED, nada gravado', async () => {
      const res = await http
        .post('/v1/transactions')
        .send({ ...body, totalAmountCents: 12.5 })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain('totalAmountCents');
      expect(service.create).not.toHaveBeenCalled();
    });

    it('unitPriceCents em reais (24.9) → 400 no campo do item', async () => {
      const res = await http
        .post('/v1/transactions')
        .send({ ...body, items: [{ name: 'Arroz', unitPriceCents: 24.9 }] })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(
        'items.0.unitPriceCents',
      );
      expect(service.create).not.toHaveBeenCalled();
    });

    it('campos antigos em reais (totalAmount, unitPrice) → 400', async () => {
      const { totalAmountCents, ...rest } = body;
      await http
        .post('/v1/transactions')
        .send({ ...rest, totalAmount: totalAmountCents / 100 })
        .expect(400);
      await http
        .post('/v1/transactions')
        .send({ ...body, items: [{ name: 'Arroz', unitPrice: 250.9 }] })
        .expect(400);
      await http.patch(`/v1/transactions/${TX_ID}`).send({ totalAmount: 10 }).expect(400);
      expect(service.create).not.toHaveBeenCalled();
      expect(service.update).not.toHaveBeenCalled();
    });

    it('PATCH com totalAmountCents inteiro → 200; null → 400 VALIDATION_FAILED (nunca 500)', async () => {
      await http.patch(`/v1/transactions/${TX_ID}`).send({ totalAmountCents: 1000 }).expect(200);
      expect(service.update).toHaveBeenCalledWith(TX_ID, USER.id, { totalAmountCents: 1000 });

      for (const field of ['totalAmountCents', 'description', 'date', 'type', 'paymentMethod']) {
        const res = await http
          .patch(`/v1/transactions/${TX_ID}`)
          .send({ [field]: null })
          .expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(field);
      }
      expect(service.update).toHaveBeenCalledTimes(1);
    });

    it('PATCH com category: null continua limpando a categoria (coluna nullable)', async () => {
      await http.patch(`/v1/transactions/${TX_ID}`).send({ category: null }).expect(200);
      expect(service.update).toHaveBeenCalledWith(TX_ID, USER.id, { category: null });
    });

    it('query dateFrom/dateTo só YYYY-MM-DD estrito (divergência 10)', async () => {
      service.findAll.mockResolvedValue({ data: [], total: 0, page: 1, limit: 20 });
      await http.get('/v1/transactions?dateFrom=2026-04-01&dateTo=2026-04-30').expect(200);
      for (const q of ['dateFrom=2026-04-01T10:00:00Z', 'dateTo=2026-02-30', 'dateFrom=20260401']) {
        const res = await http.get(`/v1/transactions?${q}`).expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(service.findAll).toHaveBeenCalledTimes(1);
    });
  });

  describe('saída', () => {
    it('GET /v1/transactions → página com resumo em centavos, sem userId nem relações', async () => {
      service.findAll.mockResolvedValue({ data: [entity()], total: 1, page: 1, limit: 20 });

      const res = await http.get('/v1/transactions').expect(200);

      expect(res.body).toEqual({
        data: [
          {
            id: TX_ID,
            description: 'Mercado',
            totalAmountCents: 25090,
            date: '2026-04-01',
            type: 'variable',
            category: null,
            cardId: null,
            paymentMethod: 'pix',
            createdAt: CREATED.toISOString(),
            updatedAt: CREATED.toISOString(),
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      });
    });

    it('POST de compra 3x no cartão → 201 com o detalhe: 3 parcelas (centavos, vencimento/mês da fatura) e ids dos itens', async () => {
      const saved = entity({
        totalAmount: '300.00',
        cardId: 'card-1',
        paymentMethod: PaymentMethod.CREDIT_CARD,
        items: [{ id: 'item-1', name: 'TV', quantity: 1, unitPrice: '300.00' }],
      } as never);
      const installments = [3, 1, 2].map((n) => ({
        id: `inst-${n}`,
        number: n,
        totalInstallments: 3,
        amount: '100.00',
        dueDate: `2026-0${n + 3}-17`,
        closingDate: `2026-0${n + 3}-10`,
        status: InstallmentStatus.PENDING,
      }));
      service.create.mockResolvedValue(saved);
      service.findDetail.mockResolvedValue({
        transaction: { ...saved, installments, splits: [] },
        installmentStates: new Map(
          installments.map((i) => [
            i.id,
            { status: 'pending', coveredAmount: 0, remainingAmount: 100 } as LedgerItemState,
          ]),
        ),
      });
      const body = {
        description: 'TV',
        totalAmountCents: 30000,
        date: '2026-03-20',
        type: 'variable',
        cardId: '0b6c1a52-3a9e-4c55-8f0e-2f1f5a3e9c11',
        installmentsCount: 3,
        items: [{ name: 'TV', quantity: 1, unitPriceCents: 30000 }],
      };

      const res = await http.post('/v1/transactions').send(body).expect(201);

      // detalhe lido depois da escrita (commit), não dentro dela
      expect(service.findDetail).toHaveBeenCalledWith(TX_ID, USER.id);
      expect(service.create.mock.invocationCallOrder[0]).toBeLessThan(
        service.findDetail.mock.invocationCallOrder[0],
      );
      expect(res.body).not.toHaveProperty('userId');
      expect(res.body.totalAmountCents).toBe(30000);
      expect(res.body.items).toEqual([
        { id: 'item-1', name: 'TV', quantity: 1, unitPriceCents: 30000 },
      ]);
      expect(
        res.body.installments.map((i: { number: number; amountCents: number; dueDate: string }) => [
          i.number,
          i.amountCents,
          i.dueDate,
          i.dueDate.slice(0, 7), // mês da fatura = mês do vencimento
        ]),
      ).toEqual([
        [1, 10000, '2026-04-17', '2026-04'],
        [2, 10000, '2026-05-17', '2026-05'],
        [3, 10000, '2026-06-17', '2026-06'],
      ]);
      expect(res.body.splits).toEqual([]);
    });

    it('PATCH devolve o detalhe lido depois da escrita, sem userId', async () => {
      const updated = await http.patch(`/v1/transactions/${TX_ID}`).send({}).expect(200);
      expect(service.findDetail).toHaveBeenCalledWith(TX_ID, USER.id);
      expect(service.update.mock.invocationCallOrder[0]).toBeLessThan(
        service.findDetail.mock.invocationCallOrder[0],
      );
      expect(updated.body.totalAmountCents).toBe(25090);
      expect(updated.body.items).toEqual([
        { id: 'item-1', name: 'Arroz', quantity: 1, unitPriceCents: 25090 },
      ]);
      expect(updated.body).toHaveProperty('installments', []);
      expect(updated.body).not.toHaveProperty('userId');
    });

    it('GET /v1/transactions/:id → detalhe com itens, parcelas e splits (contato sem telefone)', async () => {
      const states = new Map<string, LedgerItemState>([
        ['inst-1', { status: 'pending', coveredAmount: 0, remainingAmount: 250.9 }],
      ]);
      service.findDetail.mockResolvedValue({
        transaction: entity({
          cardId: 'card-1',
          paymentMethod: PaymentMethod.CREDIT_CARD,
          installments: [
            {
              id: 'inst-1',
              number: 1,
              totalInstallments: 1,
              amount: '250.90',
              dueDate: '2026-04-17',
              closingDate: '2026-04-10',
              status: InstallmentStatus.PENDING,
            },
          ] as never,
          splits: [
            {
              id: 's-1',
              contactId: 'c-1',
              contact: { id: 'c-1', name: 'Ana', email: null, phone: '+55', userId: 'u-1' },
              assignedAmount: '10.00',
              status: SplitStatus.PENDING,
              paidAt: null,
              transactionId: TX_ID,
              itemId: null,
            },
          ] as never,
        }),
        installmentStates: states,
      });

      const res = await http.get(`/v1/transactions/${TX_ID}`).expect(200);

      expect(service.findDetail).toHaveBeenCalledWith(TX_ID, USER.id);
      expect(res.body).not.toHaveProperty('userId');
      expect(res.body.items).toEqual([
        { id: 'item-1', name: 'Arroz', quantity: 1, unitPriceCents: 25090 },
      ]);
      expect(res.body.installments[0]).toMatchObject({
        amountCents: 25090,
        status: 'pending',
        coveredAmountCents: 0,
        remainingAmountCents: 25090,
        dueDate: '2026-04-17',
      });
      expect(res.body.splits[0].contact).toEqual({ id: 'c-1', name: 'Ana', email: null });
      expect(res.body.splits[0].assignedAmountCents).toBe(1000);
    });

    it('transação sem splits carregados não inventa itens: listas vazias', async () => {
      service.findDetail.mockResolvedValue({
        transaction: entity({ items: [], splits: [] }),
        installmentStates: new Map(),
      });
      const res = await http.get(`/v1/transactions/${TX_ID}`).expect(200);
      expect(res.body.splits).toEqual([]);
      expect(res.body.installments).toEqual([]);
    });

    it('DELETE → 204 sem corpo', async () => {
      const res = await http.delete(`/v1/transactions/${TX_ID}`).expect(204);
      expect(res.body).toEqual({});
      expect(service.remove).toHaveBeenCalledWith(TX_ID, USER.id);
    });
  });

  describe('Swagger', () => {
    const op = (path: string, method: string) => doc.paths[path][method];
    const txPaths = () =>
      Object.entries(doc.paths as Record<string, Record<string, any>>).filter(([p]) =>
        p.startsWith('/v1/transactions'),
      );

    it('toda rota tem summary e todo erro documentado usa ApiErrorResponseDto com description', () => {
      const ops = txPaths().flatMap(([, methods]) => Object.values(methods));
      expect(ops).toHaveLength(5);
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
      // POST também 404: o detalhe é relido depois do commit (corrida aceita, api-contract.md)
      ['/v1/transactions', 'post', ['201', '400', '403', '404', '409', '422']],
      ['/v1/transactions', 'get', ['200', '400']],
      ['/v1/transactions/{id}', 'get', ['200', '400', '403', '404']],
      ['/v1/transactions/{id}', 'patch', ['200', '400', '403', '404', '409', '422']],
      ['/v1/transactions/{id}', 'delete', ['204', '400', '403', '404', '409']],
    ])('%s %s documenta %p', (path, method, statuses) => {
      // 401 e 503 AUTH_PROVIDER_UNAVAILABLE (AuthGuard) valem para todas as rotas da classe
      expect(Object.keys(op(path, method).responses).sort()).toEqual(
        [...statuses, '401', '503'].sort(),
      );
    });

    it('POST e PATCH documentam o 404 TRANSACTION_NOT_FOUND da releitura após o commit', () => {
      for (const method of ['post', 'patch']) {
        const notFound = op(
          method === 'post' ? '/v1/transactions' : '/v1/transactions/{id}',
          method,
        ).responses['404'];
        expect(notFound.description).toContain('TRANSACTION_NOT_FOUND');
        expect(notFound.description).toMatch(/relid|releitura/i);
      }
    });

    it('descriptions citam os codes do service', () => {
      const post = op('/v1/transactions', 'post').responses;
      expect(post['400'].description).toContain('TRANSACTION_INVALID_CARD');
      expect(post['403'].description).toContain('PLAN_REQUIRED');
      expect(post['403'].description).toContain('details.requiredPlan');
      for (const code of [
        'TOTAL_LESS_THAN_INSTALLMENTS',
        'CARD_ARCHIVED',
        'ITEMS_TOTAL_MISMATCH',
      ]) {
        expect(post['422'].description).toContain(code);
      }
      const patch = op('/v1/transactions/{id}', 'patch').responses;
      expect(patch['422'].description).toContain('TOTAL_LESS_THAN_INSTALLMENTS');
      expect(patch['409'].description).toContain('CONCURRENT_UPDATE');
      const del = op('/v1/transactions/{id}', 'delete').responses;
      expect(del['409'].description).toContain('TRANSACTION_HAS_PENDING_SPLITS');
      expect(del['204'].description).toMatch(/\S/);
    });

    it('GET /v1/transactions é paginado com TransactionResponseDto', () => {
      const schema = op('/v1/transactions', 'get').responses['200'].content['application/json']
        .schema;
      expect(schema.allOf[0].$ref).toBe('#/components/schemas/PaginatedResponseDto');
      expect(schema.allOf[1].properties.data.items.$ref).toBe(
        '#/components/schemas/TransactionResponseDto',
      );
      const detail = op('/v1/transactions/{id}', 'get').responses['200'].content['application/json']
        .schema;
      expect(detail.$ref).toBe('#/components/schemas/TransactionDetailResponseDto');
    });

    it('POST (201) e PATCH (200) devolvem TransactionDetailResponseDto', () => {
      const ref = (path: string, method: string, status: string) =>
        op(path, method).responses[status].content['application/json'].schema.$ref;
      expect(ref('/v1/transactions', 'post', '201')).toBe(
        '#/components/schemas/TransactionDetailResponseDto',
      );
      expect(ref('/v1/transactions/{id}', 'patch', '200')).toBe(
        '#/components/schemas/TransactionDetailResponseDto',
      );
    });

    it('regra do paymentMethod fica na description da operação (enumName descarta a da propriedade)', () => {
      const post = op('/v1/transactions', 'post').description as string;
      expect(post).toContain('paymentMethod');
      expect(post).toContain('credit_card');
      expect(post).toContain('pix');
      expect(post).toContain('Na entrada (POST), paymentMethod null = omitido (C28).');
      expect(post).toContain('Só na resposta, null = transação legada');
      const patch = op('/v1/transactions/{id}', 'patch').description as string;
      expect(patch).toContain('paymentMethod');
      expect(op('/v1/transactions/{id}', 'get').description).toContain('null');
      expect(op('/v1/transactions', 'get').description).toContain(
        'paymentMethod null = transação legada',
      );
    });

    it('regra do status derivado das parcelas fica na description das operações que devolvem o detalhe', () => {
      for (const [path, method] of [
        ['/v1/transactions', 'post'],
        ['/v1/transactions/{id}', 'get'],
        ['/v1/transactions/{id}', 'patch'],
      ]) {
        const description = op(path, method).description as string;
        expect(description).toContain('installments[].status');
        expect(description).toContain('paid = totalmente coberta');
        expect(description).toContain('overdue');
      }
    });

    it('datas de entrada (date) declaram format date', () => {
      const { schemas } = doc.components;
      expect(schemas.CreateTransactionDto.properties.date).toMatchObject({ format: 'date' });
      expect(schemas.UpdateTransactionDto.properties.date).toMatchObject({ format: 'date' });
    });

    it('TransactionResponseDto: centavos inteiros, nulos explícitos, enums nomeados, sem userId', () => {
      const s = doc.components.schemas.TransactionResponseDto;
      expect(Object.keys(s.properties).sort()).toEqual(
        [
          'id',
          'description',
          'totalAmountCents',
          'date',
          'type',
          'category',
          'cardId',
          'paymentMethod',
          'createdAt',
          'updatedAt',
        ].sort(),
      );
      expect(s.properties.totalAmountCents.type).toBe('integer');
      expect(s.properties.date).toMatchObject({ type: 'string', format: 'date' });
      for (const f of ['category', 'cardId', 'paymentMethod']) {
        expect(s.properties[f].nullable).toBe(true);
      }
      expect(s.required).toEqual(expect.arrayContaining(['category', 'cardId', 'paymentMethod']));
      const enumRef = (p: any) => p.$ref ?? p.allOf?.[0]?.$ref;
      expect(enumRef(s.properties.type)).toBe('#/components/schemas/TransactionType');
      expect(enumRef(s.properties.paymentMethod)).toBe('#/components/schemas/PaymentMethod');
    });

    it('TransactionDetailResponseDto: items, installments e splits tipados em centavos', () => {
      const { schemas } = doc.components;
      const d = schemas.TransactionDetailResponseDto;
      expect(d.properties).not.toHaveProperty('userId');
      expect(d.properties.totalAmountCents.type).toBe('integer');
      const ref = (p: any) => p.items.$ref.replace('#/components/schemas/', '');
      const item = schemas[ref(d.properties.items)];
      const inst = schemas[ref(d.properties.installments)];
      const split = schemas[ref(d.properties.splits)];
      expect(item.properties.unitPriceCents.type).toBe('integer');
      expect(item.properties).not.toHaveProperty('unitPrice');
      for (const f of ['amountCents', 'coveredAmountCents', 'remainingAmountCents']) {
        expect(inst.properties[f].type).toBe('integer');
      }
      expect(inst.properties.dueDate).toMatchObject({ type: 'string', format: 'date' });
      expect(split.properties.assignedAmountCents.type).toBe('integer');
      expect(split.properties).not.toHaveProperty('assignedAmount');
      expect(split.properties.paidAt.nullable).toBe(true);
      expect(split.properties.itemId.nullable).toBe(true);
    });

    it('entradas: totalAmountCents/unitPriceCents inteiros; query de datas em format date', () => {
      const { schemas } = doc.components;
      expect(schemas.CreateTransactionDto.properties.totalAmountCents).toMatchObject({
        type: 'integer',
        minimum: 1,
      });
      expect(schemas.CreateTransactionDto.properties).not.toHaveProperty('totalAmount');
      expect(schemas.CreateTransactionItemDto.properties.unitPriceCents).toMatchObject({
        type: 'integer',
        minimum: 0,
      });
      expect(schemas.UpdateTransactionDto.properties.totalAmountCents.type).toBe('integer');
      const params = op('/v1/transactions', 'get').parameters as any[];
      for (const name of ['dateFrom', 'dateTo']) {
        expect(params.find((p) => p.name === name).schema).toMatchObject({ format: 'date' });
      }
    });
  });
});
