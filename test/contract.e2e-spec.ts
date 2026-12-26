import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { HealthCheckError } from '@nestjs/terminus';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { FirebaseAdminService } from '../src/firebase/firebase-admin.service';
import { AccountPurgeQueue } from '../src/users/account-purge/account-purge.queue';
import { RedisHealthIndicator } from '../src/health/redis.health';
import { User } from '../src/users/entities/user.entity';
import { Plan } from '../src/users/enums/plan.enum';
import { expectResponseToMatchSpec, HttpMethod } from './contract/openapi-contract';

/**
 * Teste de contrato (C12): a API real (AppModule completo + `configureApp` + Postgres + Redis)
 * responde exatamente o que o `openapi.json` versionado documenta — status e corpo, sem campo a
 * mais (ex.: `userId`). Só o Firebase é falso: `verifyIdToken` devolve o uid de um usuário
 * PREMIUM semeado, e todo o resto da autenticação (FirebaseStrategy, cache de sessão, TierGuard)
 * é o real. Requer `make up && make migration-run` (local) ou os services do CI.
 */
const restoreEnv = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

describe('Contrato OpenAPI (e2e, banco real)', () => {
  const MONTH = '2026-12';
  const MISSING_ID = '00000000-0000-4000-8000-000000000000';

  let app: INestApplication;
  let db: DataSource;
  let user: User;
  /** Usuário BASIC: prova o 403 PLAN_REQUIRED com `details.requiredPlan`. */
  let basicUser: User;
  /** Usuário só para `DELETE /v1/users/me` (não derruba o titular dos outros testes). */
  let doomedUser: User;
  const token = `contract-${randomUUID()}`;
  const basicToken = `contract-basic-${randomUUID()}`;
  const doomedToken = `contract-doomed-${randomUUID()}`;
  const firebaseAdmin = {
    verifyIdToken: jest.fn(),
    revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
    disableAndRevoke: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
  };
  // A fila da purga (BullMQ) é mock: o contrato aqui é o HTTP, não o job (account-deletion e2e)
  const purgeQueue = { schedule: jest.fn().mockResolvedValue(undefined) };

  /** `auth`: `true` = token do titular PREMIUM, `false` = sem token, string = outro token. */
  const call = (method: HttpMethod, url: string, body?: object, auth: boolean | string = true) => {
    const req = request(app.getHttpServer())[method](url);
    if (auth) req.set('Authorization', `Bearer ${auth === true ? token : auth}`);
    return body ? req.send(body) : req;
  };

  /** Faz a chamada, confere o status esperado e valida contra o spec. */
  const expectContract = async (
    method: HttpMethod,
    pathTemplate: string,
    url: string,
    status: number | number[],
    body?: object,
    auth: boolean | string = true,
  ) => {
    const res = await call(method, url, body, auth);
    expectResponseToMatchSpec(res, method, pathTemplate);
    const accepted = Array.isArray(status) ? status : [status];
    if (!accepted.includes(res.status)) {
      throw new Error(
        `${method.toUpperCase()} ${url}: esperado ${accepted.join('/')}, veio ${res.status}\n` +
          JSON.stringify(res.body),
      );
    }
    return res;
  };

  const ids: Record<string, string> = {};

  beforeAll(async () => {
    // Throttler real (Redis), mas com folga: o teste faz dezenas de chamadas por segundo
    // (lidos só na montagem do ThrottlerModule; restaurados logo depois)
    const previous = [process.env.THROTTLE_SHORT_LIMIT, process.env.THROTTLE_MEDIUM_LIMIT];
    process.env.THROTTLE_SHORT_LIMIT = '10000';
    process.env.THROTTLE_MEDIUM_LIMIT = '100000';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FirebaseAdminService)
      .useValue(firebaseAdmin)
      .overrideProvider(AccountPurgeQueue)
      .useValue(purgeQueue)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { server: false });
    await app.init();
    db = app.get(DataSource);
    restoreEnv('THROTTLE_SHORT_LIMIT', previous[0]);
    restoreEnv('THROTTLE_MEDIUM_LIMIT', previous[1]);

    // sem displayName de propósito: o DEFAULT '' da coluna preenche (o contrato exige string)
    const seed = (plan: Plan) =>
      db.getRepository(User).save({
        firebaseUid: `contract-${randomUUID()}`,
        email: `contract-${randomUUID()}@test.local`,
        plan,
      });
    user = await seed(Plan.PREMIUM);
    basicUser = await seed(Plan.BASIC);
    doomedUser = await seed(Plan.PREMIUM);
    const byToken: Record<string, User> = {
      [token]: user,
      [basicToken]: basicUser,
      [doomedToken]: doomedUser,
    };
    firebaseAdmin.verifyIdToken.mockImplementation(async (idToken: string) => {
      const owner = byToken[idToken];
      if (!owner) throw Object.assign(new Error('invalid'), { code: 'auth/argument-error' });
      const now = Math.floor(Date.now() / 1000);
      return {
        uid: owner.firebaseUid,
        email: owner.email,
        exp: now + 3600,
        auth_time: now, // login recente (RecentAuthGuard do DELETE /users/me)
        firebase: { sign_in_provider: 'password' },
      };
    });
  });

  afterAll(async () => {
    // cascata nos dados de cada usuário (o "doomed" normalmente já foi excluído pela API)
    for (const u of [user, basicUser, doomedUser]) {
      if (u) await db.getRepository(User).delete(u.id);
    }
    // `app.close()` fecha também os clientes Redis do cache e do throttler (hooks de shutdown —
    // test/app-shutdown.e2e-spec.ts)
    await app?.close();
  });

  describe('health', () => {
    it('GET /health/live → 200', () => expectContract('get', '/health/live', '/health/live', 200));

    it('GET /health → 200', () => expectContract('get', '/health', '/health', 200));

    it('GET /health com Redis fora → 503 no corpo de erro', async () => {
      const spy = jest
        .spyOn(app.get(RedisHealthIndicator), 'isHealthy')
        .mockRejectedValueOnce(
          new HealthCheckError('Redis check failed', { redis: { status: 'down' } }),
        );
      try {
        await expectContract('get', '/health', '/health', 503);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('users', () => {
    it('GET /v1/users/me → 200', () => expectContract('get', '/v1/users/me', '/v1/users/me', 200));

    it('PATCH /v1/users/me → 200', () =>
      expectContract('patch', '/v1/users/me', '/v1/users/me', 200, { displayName: 'Contrato' }));

    it('GET /v1/users/me sem token → 401', () =>
      expectContract('get', '/v1/users/me', '/v1/users/me', 401, undefined, false));

    it('PATCH /v1/users/me com campo extra → 400 VALIDATION_FAILED', () =>
      expectContract('patch', '/v1/users/me', '/v1/users/me', 400, { userId: 'x' }));

    it('linha criada sem displayName recebe "" do DEFAULT da coluna (NOT NULL)', async () => {
      const row = await db.getRepository(User).findOneByOrFail({ id: basicUser.id });
      expect(row.displayName).toBe('');
    });
  });

  describe('cards', () => {
    it('POST /v1/cards → 201', async () => {
      const res = await expectContract('post', '/v1/cards', '/v1/cards', 201, {
        name: 'Cartão contrato',
        brand: 'visa',
        closingDay: 25,
        dueDay: 5,
        creditLimitCents: 500000,
      });
      ids.card = (res.body as { id: string }).id;
    });

    it('GET /v1/cards → 200', () => expectContract('get', '/v1/cards', '/v1/cards', 200));

    it('GET /v1/cards/{id} → 200', () =>
      expectContract('get', '/v1/cards/{id}', `/v1/cards/${ids.card}`, 200));

    it('GET /v1/cards/{id} inexistente → 404', () =>
      expectContract('get', '/v1/cards/{id}', `/v1/cards/${MISSING_ID}`, 404));

    it('GET /v1/cards/{id} não-UUID → 400', () =>
      expectContract('get', '/v1/cards/{id}', '/v1/cards/nao-uuid', 400));

    it('POST /v1/cards com limite em reais → 400 VALIDATION_FAILED', () =>
      expectContract('post', '/v1/cards', '/v1/cards', 400, {
        name: 'X',
        brand: 'visa',
        closingDay: 25,
        dueDay: 5,
        creditLimitCents: 12.5,
      }));

    it('POST /v1/cards com plano basic → 403 PLAN_REQUIRED com details.requiredPlan', async () => {
      const res = await expectContract(
        'post',
        '/v1/cards',
        '/v1/cards',
        403,
        { name: 'X', brand: 'visa', closingDay: 25, dueDay: 5, creditLimitCents: 0 },
        basicToken,
      );
      expect(res.body).toMatchObject({
        statusCode: 403,
        code: 'PLAN_REQUIRED',
        details: { requiredPlan: 'intermediate' },
      });
    });

    it('PATCH /v1/cards/{id} → 200', () =>
      expectContract('patch', '/v1/cards/{id}', `/v1/cards/${ids.card}`, 200, {
        name: 'Cartão contrato editado',
      }));

    it('PATCH /v1/cards/{id} inexistente → 404', () =>
      expectContract('patch', '/v1/cards/{id}', `/v1/cards/${MISSING_ID}`, 404, { name: 'X' }));

    it('DELETE /v1/cards/{id} → 204 (arquiva) e POST /v1/cards/{id}/restore → 200', async () => {
      const created = await expectContract('post', '/v1/cards', '/v1/cards', 201, {
        name: 'Cartão descartável',
        brand: 'master',
        closingDay: 10,
        dueDay: 17,
        creditLimitCents: 0,
      });
      const id = (created.body as { id: string }).id;
      await expectContract('delete', '/v1/cards/{id}', `/v1/cards/${id}`, 204);
      const restored = await expectContract(
        'post',
        '/v1/cards/{id}/restore',
        `/v1/cards/${id}/restore`,
        200,
      );
      expect((restored.body as { archivedAt: unknown }).archivedAt).toBeNull();
    });

    it('POST /v1/cards/{id}/restore inexistente → 404', () =>
      expectContract('post', '/v1/cards/{id}/restore', `/v1/cards/${MISSING_ID}/restore`, 404));
  });

  describe('transactions', () => {
    it('POST /v1/transactions simples → 201 (detalhe)', async () => {
      const res = await expectContract('post', '/v1/transactions', '/v1/transactions', 201, {
        description: 'Jantar contrato',
        totalAmountCents: 30000,
        date: '2026-11-10',
        type: 'variable',
        paymentMethod: 'pix',
      });
      ids.transaction = (res.body as { id: string }).id;
    });

    it('POST /v1/transactions com item sem quantity → 201, item com quantity 1 (C24)', async () => {
      const res = await expectContract('post', '/v1/transactions', '/v1/transactions', 201, {
        description: 'Compra com item sem quantidade',
        totalAmountCents: 500,
        date: '2026-11-10',
        type: 'variable',
        paymentMethod: 'pix',
        items: [{ name: 'Café', unitPriceCents: 500 }],
      });
      const body = res.body as { items: { quantity: number }[] };
      expect(body.items).toHaveLength(1);
      expect(body.items[0].quantity).toBe(1);
    });

    it('POST /v1/transactions compra no cartão parcelada → 201 (detalhe com parcelas)', async () => {
      const res = await expectContract('post', '/v1/transactions', '/v1/transactions', 201, {
        description: 'Compra parcelada contrato',
        totalAmountCents: 90000,
        date: '2026-11-10',
        type: 'variable',
        cardId: ids.card,
        paymentMethod: 'credit_card',
        installmentsCount: 3,
      });
      const body = res.body as { id: string; installments: { id: string }[] };
      expect(body.installments).toHaveLength(3);
      ids.cardTransaction = body.id;
      ids.installment = body.installments[0].id;
    });

    it('GET /v1/transactions → 200 (paginado)', () =>
      expectContract('get', '/v1/transactions', '/v1/transactions', 200));

    it('GET /v1/transactions/{id} → 200', () =>
      expectContract(
        'get',
        '/v1/transactions/{id}',
        `/v1/transactions/${ids.cardTransaction}`,
        200,
      ));

    it('POST /v1/transactions com total em reais → 400 VALIDATION_FAILED', () =>
      expectContract('post', '/v1/transactions', '/v1/transactions', 400, {
        description: 'X',
        totalAmountCents: 12.5,
        date: '2026-11-10',
        type: 'variable',
      }));

    it('GET /v1/transactions/{id} inexistente → 404', () =>
      expectContract('get', '/v1/transactions/{id}', `/v1/transactions/${MISSING_ID}`, 404));

    it('POST compra no cartão com total < nº de parcelas → 422 TOTAL_LESS_THAN_INSTALLMENTS', async () => {
      const res = await expectContract('post', '/v1/transactions', '/v1/transactions', 422, {
        description: 'Compra impossível',
        totalAmountCents: 2,
        date: '2026-11-10',
        type: 'variable',
        cardId: ids.card,
        installmentsCount: 3,
      });
      expect((res.body as { code: string }).code).toBe('TOTAL_LESS_THAN_INSTALLMENTS');
    });

    it('PATCH /v1/transactions/{id} → 200 (detalhe)', () =>
      expectContract('patch', '/v1/transactions/{id}', `/v1/transactions/${ids.transaction}`, 200, {
        description: 'Jantar contrato editado',
      }));

    it('PATCH /v1/transactions/{id} inexistente → 404', () =>
      expectContract('patch', '/v1/transactions/{id}', `/v1/transactions/${MISSING_ID}`, 404, {
        description: 'X',
      }));

    it('DELETE /v1/transactions/{id} → 204', async () => {
      const created = await expectContract('post', '/v1/transactions', '/v1/transactions', 201, {
        description: 'Transação descartável',
        totalAmountCents: 1000,
        date: '2026-11-11',
        type: 'variable',
      });
      await expectContract(
        'delete',
        '/v1/transactions/{id}',
        `/v1/transactions/${(created.body as { id: string }).id}`,
        204,
      );
    });

    it('DELETE /v1/transactions/{id} inexistente → 404', () =>
      expectContract('delete', '/v1/transactions/{id}', `/v1/transactions/${MISSING_ID}`, 404));
  });

  describe('card-invoices', () => {
    it('POST charges → 201 e DELETE charges/{id} → 204', async () => {
      const base = `/v1/cards/${ids.card}/invoices/${MONTH}/charges`;
      const res = await expectContract(
        'post',
        '/v1/cards/{cardId}/invoices/{month}/charges',
        base,
        201,
        { amountCents: 1500, description: 'Juros contrato' },
      );
      await expectContract(
        'delete',
        '/v1/cards/{cardId}/invoices/{month}/charges/{id}',
        `${base}/${(res.body as { id: string }).id}`,
        204,
      );
    });

    it('POST payments com valor zero → 400 VALIDATION_FAILED', () =>
      expectContract(
        'post',
        '/v1/cards/{cardId}/invoices/{month}/payments',
        `/v1/cards/${ids.card}/invoices/${MONTH}/payments`,
        400,
        { amountCents: 0 },
      ));

    it('POST payments em cartão inexistente → 404', () =>
      expectContract(
        'post',
        '/v1/cards/{cardId}/invoices/{month}/payments',
        `/v1/cards/${MISSING_ID}/invoices/${MONTH}/payments`,
        404,
        { amountCents: 100 },
      ));
  });

  describe('installments', () => {
    it('GET /v1/installments → 200 (paginado)', () =>
      expectContract('get', '/v1/installments', '/v1/installments', 200));

    it('GET /v1/installments/{id} → 200', () =>
      expectContract('get', '/v1/installments/{id}', `/v1/installments/${ids.installment}`, 200));

    it('GET /v1/installments/{id} inexistente → 404', () =>
      expectContract('get', '/v1/installments/{id}', `/v1/installments/${MISSING_ID}`, 404));

    it('PATCH /v1/installments/{id} de parcela de cartão → 422 CARD_INSTALLMENT_PAID_VIA_INVOICE', async () => {
      const res = await expectContract(
        'patch',
        '/v1/installments/{id}',
        `/v1/installments/${ids.installment}`,
        422,
        { status: 'paid' },
      );
      expect((res.body as { code: string }).code).toBe('CARD_INSTALLMENT_PAID_VIA_INVOICE');
    });

    it('PATCH /v1/installments/{id} com status inválido → 400 VALIDATION_FAILED', () =>
      expectContract('patch', '/v1/installments/{id}', `/v1/installments/${ids.installment}`, 400, {
        status: 'quitada',
      }));

    it('PATCH /v1/installments/{id} inexistente → 404', () =>
      expectContract('patch', '/v1/installments/{id}', `/v1/installments/${MISSING_ID}`, 404, {
        status: 'paid',
      }));
  });

  describe('contacts', () => {
    it('POST /v1/contacts → 201', async () => {
      const res = await expectContract('post', '/v1/contacts', '/v1/contacts', 201, {
        name: 'Carlos Contrato',
        email: `carlos-${randomUUID()}@contract.test`,
      });
      ids.contact = (res.body as { id: string }).id;
    });

    it('GET /v1/contacts → 200 (paginado)', () =>
      expectContract('get', '/v1/contacts', '/v1/contacts', 200));

    it('GET /v1/contacts/{id} → 200', () =>
      expectContract('get', '/v1/contacts/{id}', `/v1/contacts/${ids.contact}`, 200));

    it('POST /v1/contacts sem nome → 400 VALIDATION_FAILED', () =>
      expectContract('post', '/v1/contacts', '/v1/contacts', 400, {}));

    it('PATCH /v1/contacts/{id} → 200 (phone null limpa)', async () => {
      const res = await expectContract(
        'patch',
        '/v1/contacts/{id}',
        `/v1/contacts/${ids.contact}`,
        200,
        {
          name: 'Carlos Contrato Editado',
          phone: null,
        },
      );
      expect((res.body as { phone: unknown }).phone).toBeNull();
    });

    it('PATCH /v1/contacts/{id} com name null → 400 VALIDATION_FAILED', () =>
      expectContract('patch', '/v1/contacts/{id}', `/v1/contacts/${ids.contact}`, 400, {
        name: null,
      }));

    it('DELETE /v1/contacts/{id} → 204', async () => {
      const created = await expectContract('post', '/v1/contacts', '/v1/contacts', 201, {
        name: 'Contato descartável',
      });
      await expectContract(
        'delete',
        '/v1/contacts/{id}',
        `/v1/contacts/${(created.body as { id: string }).id}`,
        204,
      );
    });

    it('DELETE /v1/contacts/{id} inexistente → 404', () =>
      expectContract('delete', '/v1/contacts/{id}', `/v1/contacts/${MISSING_ID}`, 404));
  });

  describe('splits', () => {
    it('POST /v1/splits → 201', async () => {
      const res = await expectContract('post', '/v1/splits', '/v1/splits', 201, {
        contactId: ids.contact,
        transactionId: ids.transaction,
        assignedAmountCents: 10000,
      });
      ids.split = (res.body as { id: string }).id;
    });

    it('GET /v1/splits → 200 (paginado)', () =>
      expectContract('get', '/v1/splits', `/v1/splits?transactionId=${ids.transaction}`, 200));

    it('GET /v1/splits sem transactionId → 400 VALIDATION_FAILED', () =>
      expectContract('get', '/v1/splits', '/v1/splits', 400));

    it('GET /v1/splits/{id} → 200', () =>
      expectContract('get', '/v1/splits/{id}', `/v1/splits/${ids.split}`, 200));

    it('GET /v1/splits/{id} inexistente → 404', () =>
      expectContract('get', '/v1/splits/{id}', `/v1/splits/${MISSING_ID}`, 404));

    it('DELETE /v1/transactions/{id} com split pendente → 409 TRANSACTION_HAS_PENDING_SPLITS', async () => {
      const res = await expectContract(
        'delete',
        '/v1/transactions/{id}',
        `/v1/transactions/${ids.transaction}`,
        409,
      );
      expect((res.body as { code: string }).code).toBe('TRANSACTION_HAS_PENDING_SPLITS');
    });

    it('PATCH /v1/splits/{id} → 200 (marca recebido)', async () => {
      const res = await expectContract('patch', '/v1/splits/{id}', `/v1/splits/${ids.split}`, 200, {
        status: 'paid',
      });
      expect((res.body as { status: string }).status).toBe('paid');
    });

    it('PATCH /v1/splits/{id} inexistente → 404', () =>
      expectContract('patch', '/v1/splits/{id}', `/v1/splits/${MISSING_ID}`, 404, {
        status: 'paid',
      }));

    it('DELETE /v1/contacts/{id} com split → 409', () =>
      expectContract('delete', '/v1/contacts/{id}', `/v1/contacts/${ids.contact}`, 409));

    it('DELETE /v1/splits/{id} → 204', () =>
      expectContract('delete', '/v1/splits/{id}', `/v1/splits/${ids.split}`, 204));

    it('DELETE /v1/splits/{id} inexistente → 404', () =>
      expectContract('delete', '/v1/splits/{id}', `/v1/splits/${MISSING_ID}`, 404));
  });

  describe('assets (round trip no Postgres)', () => {
    it('POST /v1/assets → 201 e GET /v1/assets/{id} devolve o mesmo', async () => {
      const created = await expectContract('post', '/v1/assets', '/v1/assets', 201, {
        name: 'PETR4',
        type: 'stocks',
        averagePrice: 38.123456,
        currentQuantity: 10.5,
        acquisitionDate: '2026-03-15',
      });
      const id = (created.body as { id: string }).id;
      ids.asset = id;

      const read = await expectContract('get', '/v1/assets/{id}', `/v1/assets/${id}`, 200);
      expect(read.body).toEqual(created.body);
      expect(read.body).toMatchObject({
        averagePrice: 38.123456,
        currentQuantity: 10.5,
        acquisitionDate: '2026-03-15',
      });
    });

    it('GET /v1/assets → 200 (paginado)', async () => {
      const res = await expectContract('get', '/v1/assets', '/v1/assets', 200);
      expect((res.body as { data: { id: string }[] }).data.map((a) => a.id)).toContain(ids.asset);
    });

    it('GET /v1/assets/{id} inexistente → 404', () =>
      expectContract('get', '/v1/assets/{id}', `/v1/assets/${MISSING_ID}`, 404));

    it('PATCH /v1/assets/{id} → 200', async () => {
      const res = await expectContract('patch', '/v1/assets/{id}', `/v1/assets/${ids.asset}`, 200, {
        currentQuantity: 11.25,
      });
      expect((res.body as { currentQuantity: number }).currentQuantity).toBe(11.25);
    });

    it('PATCH /v1/assets/{id} com quantidade negativa → 400 VALIDATION_FAILED', () =>
      expectContract('patch', '/v1/assets/{id}', `/v1/assets/${ids.asset}`, 400, {
        currentQuantity: -1,
      }));

    it.each([1e-7, 1.1234567])(
      'POST /v1/assets com averagePrice %p (mais de 6 casas) → 400 VALIDATION_FAILED, não 500',
      async (averagePrice) => {
        const res = await expectContract('post', '/v1/assets', '/v1/assets', 400, {
          name: 'PETR4',
          type: 'stocks',
          averagePrice,
          currentQuantity: 10,
          acquisitionDate: '2026-03-15',
        });
        expect((res.body as { code: string }).code).toBe('VALIDATION_FAILED');
      },
    );

    it('PATCH /v1/assets/{id} com averagePrice 1e-7 (notação exponencial, 7 casas) → 400', async () => {
      const res = await expectContract('patch', '/v1/assets/{id}', `/v1/assets/${ids.asset}`, 400, {
        averagePrice: 1e-7,
      });
      expect((res.body as { code: string }).code).toBe('VALIDATION_FAILED');
    });

    it('POST /v1/assets com averagePrice 0.000001 (6 casas, o limite) → 201', async () => {
      const res = await expectContract('post', '/v1/assets', '/v1/assets', 201, {
        name: 'PETR4',
        type: 'stocks',
        averagePrice: 0.000001,
        currentQuantity: 10,
        acquisitionDate: '2026-03-15',
      });
      expect((res.body as { averagePrice: number }).averagePrice).toBe(0.000001);
    });

    it('DELETE /v1/assets/{id} → 204', () =>
      expectContract('delete', '/v1/assets/{id}', `/v1/assets/${ids.asset}`, 204));

    it('DELETE /v1/assets/{id} inexistente → 404', () =>
      expectContract('delete', '/v1/assets/{id}', `/v1/assets/${MISSING_ID}`, 404));
  });

  describe('reports', () => {
    it('GET monthly-summary → 200', () =>
      expectContract(
        'get',
        '/v1/reports/monthly-summary/{month}',
        '/v1/reports/monthly-summary/2026-11',
        200,
      ));

    it('GET monthly-summary com mês inválido → 400', () =>
      expectContract(
        'get',
        '/v1/reports/monthly-summary/{month}',
        '/v1/reports/monthly-summary/2026-13',
        400,
      ));

    it('GET fatura do cartão → 200', () =>
      expectContract(
        'get',
        '/v1/reports/cards/{cardId}/invoices/{month}',
        `/v1/reports/cards/${ids.card}/invoices/${MONTH}`,
        200,
      ));

    it('GET fatura de cartão inexistente → 404', () =>
      expectContract(
        'get',
        '/v1/reports/cards/{cardId}/invoices/{month}',
        `/v1/reports/cards/${MISSING_ID}/invoices/${MONTH}`,
        404,
      ));

    it('GET receivables → 200', () =>
      expectContract('get', '/v1/reports/receivables', '/v1/reports/receivables', 200));

    it('GET receivables com status inválido → 400', () =>
      expectContract('get', '/v1/reports/receivables', '/v1/reports/receivables?status=foo', 400));
  });

  describe('users — exclusão da conta (usuário próprio do teste)', () => {
    it('DELETE /v1/users/me com confirmação errada → 400 ACCOUNT_DELETION_CONFIRMATION', async () => {
      const res = await expectContract(
        'delete',
        '/v1/users/me',
        '/v1/users/me',
        400,
        { confirmation: 'excluir' },
        doomedToken,
      );
      expect((res.body as { code: string }).code).toBe('ACCOUNT_DELETION_CONFIRMATION');
      expect(purgeQueue.schedule).not.toHaveBeenCalled();
    });

    it('DELETE /v1/users/me com campo extra → 400 VALIDATION_FAILED', async () => {
      const res = await expectContract(
        'delete',
        '/v1/users/me',
        '/v1/users/me',
        400,
        { confirmation: 'EXCLUIR', userId: user.id },
        doomedToken,
      );
      expect((res.body as { code: string }).code).toBe('VALIDATION_FAILED');
    });

    it('DELETE /v1/users/me → 204 e a conta some', async () => {
      await expectContract(
        'delete',
        '/v1/users/me',
        '/v1/users/me',
        204,
        { confirmation: 'EXCLUIR' },
        doomedToken,
      );
      expect(purgeQueue.schedule).toHaveBeenCalledWith({
        userId: doomedUser.id,
        firebaseUid: doomedUser.firebaseUid,
      });
      expect(await db.getRepository(User).findOneBy({ id: doomedUser.id })).toBeNull();
    });
  });

  describe('auth', () => {
    // register tem limite próprio (3/min por IP, no Redis real): rodadas seguidas no mesmo
    // minuto recebem 429 — também documentado e validado contra o spec.
    it('POST /v1/auth/register com corpo inválido → 400 VALIDATION_FAILED', () =>
      expectContract('post', '/v1/auth/register', '/v1/auth/register', [400, 429], {}, false));

    it('POST /v1/auth/logout sem token → 401', () =>
      expectContract('post', '/v1/auth/logout', '/v1/auth/logout', 401, undefined, false));

    // Por último: invalida as sessões do usuário de teste
    it('POST /v1/auth/logout → 204', () =>
      expectContract('post', '/v1/auth/logout', '/v1/auth/logout', 204));
  });
});
