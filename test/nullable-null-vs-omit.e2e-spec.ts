import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { Clock } from '../src/common/clock';
import { Contact } from '../src/contacts/entities/contact.entity';
import { FirebaseAdminService } from '../src/firebase/firebase-admin.service';
import { InvoiceCharge } from '../src/invoices/entities/invoice-charge.entity';
import { InvoicePayment } from '../src/invoices/entities/invoice-payment.entity';
import { CostSplit } from '../src/splits/entities/cost-split.entity';
import { Transaction } from '../src/transactions/entities/transaction.entity';
import { AccountPurgeQueue } from '../src/users/account-purge/account-purge.queue';
import { User } from '../src/users/entities/user.entity';
import { Plan } from '../src/users/enums/plan.enum';

/**
 * C22 (spec 2026-12-08-limites-no-schema §4.3): para cada `@IsOptional` de body que aceita `null`,
 * `null` só vira `nullable: true` no schema se tiver o **mesmo efeito que omitir** — mesmo status,
 * mesma resposta e mesmo estado gravado. A requisição passa pela API real (ValidationPipe global,
 * services, Postgres); só o Firebase é falso.
 */

/** Campos que mudam a cada linha criada (ids, timestamps, FK para a própria linha). */
const VOLATILE = new Set(['id', 'createdAt', 'updatedAt', 'transactionId']);

const strip = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(strip);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !VOLATILE.has(k))
        .map(([k, v]) => [k, strip(v)]),
    );
  }
  return value;
};

describe('C22: null × omitido nos campos opcionais de body (e2e, banco real)', () => {
  let app: INestApplication;
  let db: DataSource;
  let user: User;
  let month: string;
  let today: string;
  const ids: Record<string, string> = {};
  const token = `c22-${randomUUID()}`;
  const firebaseAdmin = {
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn(),
    disableAndRevoke: jest.fn(),
    deleteUser: jest.fn(),
  };

  const post = (url: string, body: object) =>
    request(app.getHttpServer()).post(url).set('Authorization', `Bearer ${token}`).send(body);

  const TX_BASE = {
    description: 'Compra C22',
    totalAmountCents: 9000,
    date: '2026-12-10',
    type: 'variable',
  };

  beforeAll(async () => {
    const previous = [process.env.THROTTLE_SHORT_LIMIT, process.env.THROTTLE_MEDIUM_LIMIT];
    process.env.THROTTLE_SHORT_LIMIT = '10000';
    process.env.THROTTLE_MEDIUM_LIMIT = '100000';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FirebaseAdminService)
      .useValue(firebaseAdmin)
      .overrideProvider(AccountPurgeQueue)
      .useValue({ schedule: jest.fn() })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { server: false });
    await app.init();
    db = app.get(DataSource);
    for (const [name, value] of [
      ['THROTTLE_SHORT_LIMIT', previous[0]],
      ['THROTTLE_MEDIUM_LIMIT', previous[1]],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }

    user = await db.getRepository(User).save({
      firebaseUid: `c22-${randomUUID()}`,
      email: `c22-${randomUUID()}@test.local`,
      plan: Plan.PREMIUM,
    });
    firebaseAdmin.verifyIdToken.mockImplementation(async () => {
      const now = Math.floor(Date.now() / 1000);
      return {
        uid: user.firebaseUid,
        email: user.email,
        exp: now + 3600,
        auth_time: now,
        firebase: { sign_in_provider: 'password' },
      };
    });

    today = app.get(Clock).today();
    month = today.slice(0, 7);
    const card = await post('/v1/cards', {
      name: 'Cartão C22',
      brand: 'visa',
      closingDay: 25,
      dueDay: 5,
      creditLimitCents: 500000,
    }).expect(201);
    ids.card = card.body.id;
    const contact = await post('/v1/contacts', { name: 'Contato C22' }).expect(201);
    ids.contact = contact.body.id;
    const tx = await post('/v1/transactions', { ...TX_BASE, totalAmountCents: 100000 }).expect(201);
    ids.transaction = tx.body.id;
  });

  afterAll(async () => {
    if (user) await db.getRepository(User).delete(user.id);
    await app?.close();
  });

  interface Case {
    url: () => string;
    body: () => Record<string, unknown>;
    field: string;
    entity: EntityTarget<ObjectLiteral>;
    relations?: string[];
  }

  const txCase = (field: string, withCard: boolean): Case => ({
    url: () => '/v1/transactions',
    body: () => (withCard ? { ...TX_BASE, cardId: ids.card } : { ...TX_BASE }),
    field,
    entity: Transaction,
    relations: ['items', 'installments'],
  });

  const send = async (c: Case, mode: 'omit' | 'null') => {
    const body = { ...c.body(), ...(mode === 'null' ? { [c.field]: null } : {}) };
    const res = await post(c.url(), body);
    const row =
      res.status === 201
        ? await db
            .getRepository(c.entity)
            .findOneOrFail({ where: { id: res.body.id }, relations: c.relations })
        : undefined;
    return { status: res.status, body: strip(res.body), row: strip(row) };
  };

  const SAME_AS_OMIT: [string, Case][] = [
    ['POST /v1/transactions category (sem cartão)', txCase('category', false)],
    ['POST /v1/transactions cardId (sem cartão)', txCase('cardId', false)],
    ['POST /v1/transactions paymentMethod (sem cartão → pix)', txCase('paymentMethod', false)],
    // C28 (usuário, 2026-12-25): com cartão, null = omitido → credit_card
    [
      'POST /v1/transactions paymentMethod (com cartão → credit_card, C28)',
      txCase('paymentMethod', true),
    ],
    ['POST /v1/transactions installmentsCount (sem cartão)', txCase('installmentsCount', false)],
    [
      'POST /v1/transactions installmentsCount (com cartão → 1x)',
      txCase('installmentsCount', true),
    ],
    ['POST /v1/transactions items (sem cartão)', txCase('items', false)],
    ['POST /v1/transactions items (com cartão)', txCase('items', true)],
    ['POST /v1/transactions category (com cartão)', txCase('category', true)],
    [
      'POST /v1/contacts email',
      {
        url: () => '/v1/contacts',
        body: () => ({ name: 'Sem e-mail' }),
        field: 'email',
        entity: Contact,
      },
    ],
    [
      'POST /v1/contacts phone',
      {
        url: () => '/v1/contacts',
        body: () => ({ name: 'Sem fone' }),
        field: 'phone',
        entity: Contact,
      },
    ],
    [
      'POST charges description',
      {
        url: () => `/v1/cards/${ids.card}/invoices/${month}/charges`,
        body: () => ({ amountCents: 1500 }),
        field: 'description',
        entity: InvoiceCharge,
      },
    ],
    [
      'POST payments paidOn (padrão hoje)',
      {
        url: () => `/v1/cards/${ids.card}/invoices/${month}/payments`,
        body: () => ({ amountCents: 1000 }),
        field: 'paidOn',
        entity: InvoicePayment,
      },
    ],
    [
      'POST /v1/splits itemId',
      {
        url: () => '/v1/splits',
        body: () => ({
          contactId: ids.contact,
          transactionId: ids.transaction,
          assignedAmountCents: 1000,
        }),
        field: 'itemId',
        entity: CostSplit,
      },
    ],
  ];

  it.each(SAME_AS_OMIT)('%s: null tem o mesmo efeito que omitir', async (_, c) => {
    const omitted = await send(c, 'omit');
    const nulled = await send(c, 'null');
    expect(omitted.status).toBe(201);
    expect(nulled.status).toBe(omitted.status);
    expect(nulled.body).toEqual(omitted.body);
    expect(nulled.row).toEqual(omitted.row);
  });

  it('C28 só vale no POST: PATCH paymentMethod null → 400 VALIDATION_FAILED sem alterar a forma', async () => {
    const created = await post('/v1/transactions', { ...TX_BASE, paymentMethod: 'cash' }).expect(
      201,
    );
    const res = await request(app.getHttpServer())
      .patch(`/v1/transactions/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ paymentMethod: null })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    const row = await db.getRepository(Transaction).findOneByOrFail({ id: created.body.id });
    expect(row.paymentMethod).toBe('cash');
  });

  it('C27: PATCH contato email null/"" → 400 sem alterar; troca → 200; phone null apaga', async () => {
    const created = await post('/v1/contacts', {
      name: 'C27',
      email: `c27-${randomUUID()}@test.local`,
      phone: '+55 11 90000-0000',
    }).expect(201);
    const url = `/v1/contacts/${created.body.id}`;
    const patch = (body: object) =>
      request(app.getHttpServer()).patch(url).set('Authorization', `Bearer ${token}`).send(body);
    const stored = () => db.getRepository(Contact).findOneByOrFail({ id: created.body.id });

    for (const email of [null, '']) {
      const res = await patch({ email }).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect((await stored()).email).toBe(created.body.email);
    }

    const novo = `c27-novo-${randomUUID()}@test.local`;
    await patch({ email: novo }).expect(200);
    expect((await stored()).email).toBe(novo);

    await patch({ phone: null }).expect(200);
    expect(await stored()).toMatchObject({ email: novo, phone: null });
  });

  it('C27 vale em contato criado sem e-mail: PATCH email null/"" → 400 e continua sem e-mail', async () => {
    const created = await post('/v1/contacts', { name: 'C27 sem e-mail' }).expect(201);
    expect(created.body.email).toBeNull();
    const stored = () => db.getRepository(Contact).findOneByOrFail({ id: created.body.id });

    for (const email of [null, '']) {
      const res = await request(app.getHttpServer())
        .patch(`/v1/contacts/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ email })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect((await stored()).email).toBeNull();
    }
  });

  it('POST payments paidOn null grava hoje (o padrão), como omitido', async () => {
    const res = await post(`/v1/cards/${ids.card}/invoices/${month}/payments`, {
      amountCents: 500,
      paidOn: null,
    }).expect(201);
    expect(res.body.paidOn).toBe(today);
  });
});
