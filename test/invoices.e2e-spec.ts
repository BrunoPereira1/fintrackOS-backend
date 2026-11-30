import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { DatabaseModule } from '../src/database/database.module';
import { Clock } from '../src/common/clock';
import { ClockModule } from '../src/common/clock.module';
import { isForeignKeyViolation } from '../src/common/db-errors';
import { CardsModule } from '../src/cards/cards.module';
import { CardsService } from '../src/cards/cards.service';
import { CardInvoicesService } from '../src/cards/card-invoices.service';
import { CardBrand, CreditCard } from '../src/cards/entities/credit-card.entity';
import { TransactionsModule } from '../src/transactions/transactions.module';
import { TransactionsService } from '../src/transactions/transactions.service';
import { TransactionType } from '../src/transactions/entities/transaction.entity';
import { Installment } from '../src/installments/entities/installment.entity';
import { InvoiceLedgerQuery } from '../src/invoices/invoice-ledger.query';
import { InvoicePayment } from '../src/invoices/entities/invoice-payment.entity';
import { cardBalanceCents } from '../src/invoices/invoice-ledger.calculator';
import { User } from '../src/users/entities/user.entity';
import { sumCents, toCents } from '../src/common/money';
import { Plan } from '../src/users/enums/plan.enum';

/**
 * Pagamentos/encargos de fatura, arquivamento e D14 contra o Postgres real (fase 4a do modelo
 * de pagamento). "Hoje" fixo em 2026-03-15 via `overrideProvider(Clock)`. Cartões fecham 10 e
 * vencem 17: a fatura 2026-03 já fechou (10/03) e a aberta atual é 2026-04 (fecha 10/04).
 * Requer migrations aplicadas (`make up && make migration-run`).
 */
describe('Faturas: pagamentos, encargos e cartões (e2e, banco real)', () => {
  const TODAY = '2026-03-15';
  let moduleRef: TestingModule;
  let db: DataSource;
  let cards: CardsService;
  let cardInvoices: CardInvoicesService;
  let transactions: TransactionsService;
  let ledgers: InvoiceLedgerQuery;
  let user: User;
  let other: User;

  const newUser = () =>
    db.getRepository(User).save({
      firebaseUid: `e2e-${randomUUID()}`,
      email: `e2e-${randomUUID()}@test.local`,
      plan: Plan.PREMIUM,
    });

  const newCard = (owner: User, creditLimit = 1000) =>
    db.getRepository(CreditCard).save({
      name: 'Cartão e2e',
      brand: CardBrand.VISA,
      closingDay: 10,
      dueDay: 17,
      creditLimit,
      userId: owner.id,
    });

  const buy = (card: CreditCard, totalAmount: number, date: string, installmentsCount?: number) =>
    transactions.create(user.id, Plan.PREMIUM, {
      description: 'Compra e2e',
      totalAmountCents: toCents(totalAmount), // helper em reais; o service recebe centavos (C3)
      date,
      type: TransactionType.VARIABLE,
      cardId: card.id,
      installmentsCount,
    });

  const balance = async (cardId: string) => {
    const ledger = await ledgers.loadLedger(user.id, cardId);
    return cardBalanceCents(ledger!);
  };

  const datesOf = async (transactionId: string) =>
    (
      await db
        .getRepository(Installment)
        .find({ where: { transactionId }, order: { number: 'ASC' } })
    ).map((i) => [String(i.closingDate), String(i.dueDate)]);

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        ClockModule,
        DatabaseModule,
        CardsModule,
        TransactionsModule,
      ],
    })
      .overrideProvider(Clock)
      .useValue({ today: () => TODAY })
      .compile();
    db = moduleRef.get(DataSource);
    cards = moduleRef.get(CardsService);
    cardInvoices = moduleRef.get(CardInvoicesService);
    transactions = moduleRef.get(TransactionsService);
    ledgers = moduleRef.get(InvoiceLedgerQuery);

    user = await newUser();
    other = await newUser();
  });

  afterAll(async () => {
    if (user) await db.getRepository(User).delete(user.id); // cascade apaga o resto
    if (other) await db.getRepository(User).delete(other.id);
    await moduleRef?.close();
  });

  describe('compra nova grava closing_date (D14)', () => {
    it('cada parcela recebe o fechamento da sua fatura, sempre antes do vencimento', async () => {
      const card = await newCard(user);
      const tx = await buy(card, 300, '2026-01-05', 3);
      expect(await datesOf(tx.id)).toEqual([
        ['2026-01-10', '2026-01-17'],
        ['2026-02-10', '2026-02-17'],
        ['2026-03-10', '2026-03-17'],
      ]);
    });
  });

  describe('pagamentos e encargos refletem no razão carregado', () => {
    let card: CreditCard;

    beforeAll(async () => {
      card = await newCard(user, 1000);
      // 3 × R$ 100 vencendo 17/01, 17/02 e 17/03
      await buy(card, 300, '2026-01-05', 3);
    });

    it('sem pagamentos: dívida inteira em aberto', async () => {
      expect(await balance(card.id)).toEqual({
        outstandingCents: 30000,
        creditCents: 0,
        availableLimitCents: 70000,
      });
    });

    it('pagamento parcial, total e excedente (crédito), com o limite nunca acima de creditLimit', async () => {
      const partial = await cardInvoices.addPayment(card.id, user.id, '2026-01', {
        amountCents: 5000,
        paidOn: '2026-01-17',
      });
      expect(partial).toMatchObject({
        invoiceMonth: '2026-01',
        amountCents: 5000,
        paidOn: '2026-01-17',
      });
      expect(await balance(card.id)).toEqual({
        outstandingCents: 25000,
        creditCents: 0,
        availableLimitCents: 75000,
      });

      // paidOn omitido → hoje (D7)
      const total = await cardInvoices.addPayment(card.id, user.id, '2026-03', {
        amountCents: 25000,
      });
      expect(total.paidOn).toBe(TODAY);
      expect(await balance(card.id)).toEqual({
        outstandingCents: 0,
        creditCents: 0,
        availableLimitCents: 100000,
      });

      // Fatura aberta atual (2026-04) aceita; excedente vira crédito
      await cardInvoices.addPayment(card.id, user.id, '2026-04', { amountCents: 4000 });
      expect(await balance(card.id)).toEqual({
        outstandingCents: 0,
        creditCents: 4000,
        availableLimitCents: 100000,
      });
    });

    it('encargo consome o crédito; desfazer pagamento e encargo recalcula', async () => {
      const charge = await cardInvoices.addCharge(card.id, user.id, '2026-03', {
        amountCents: 1500,
        description: 'Juros',
      });
      expect(charge).toMatchObject({
        amountCents: 1500,
        description: 'Juros',
        invoiceMonth: '2026-03',
      });
      expect(await balance(card.id)).toEqual({
        outstandingCents: 0,
        creditCents: 2500,
        availableLimitCents: 100000,
      });

      const overpay = await db
        .getRepository(InvoicePayment)
        .findOneByOrFail({ cardId: card.id, invoiceMonth: '2026-04' });
      await cardInvoices.removePayment(card.id, user.id, '2026-04', overpay.id);
      expect(await balance(card.id)).toEqual({
        outstandingCents: 1500,
        creditCents: 0,
        availableLimitCents: 98500,
      });

      await cardInvoices.removeCharge(card.id, user.id, '2026-03', charge.id);
      expect(await balance(card.id)).toEqual({
        outstandingCents: 0,
        creditCents: 0,
        availableLimitCents: 100000,
      });
    });

    it('D9: mês além da fatura aberta atual → 422 (pagamento e encargo), nada gravado', async () => {
      const before = await db.getRepository(InvoicePayment).countBy({ cardId: card.id });
      await expect(
        cardInvoices.addPayment(card.id, user.id, '2026-05', { amountCents: 1000 }),
      ).rejects.toThrow(UnprocessableEntityException);
      await expect(
        cardInvoices.addCharge(card.id, user.id, '2026-05', { amountCents: 1000 }),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(await db.getRepository(InvoicePayment).countBy({ cardId: card.id })).toBe(before);
    });

    it('D7: paidOn depois de hoje → 400', async () => {
      await expect(
        cardInvoices.addPayment(card.id, user.id, '2026-03', {
          amountCents: 1000,
          paidOn: '2026-03-16',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('desfazer lançamento de outro mês, de outro cartão ou inexistente → 404', async () => {
      const p = await cardInvoices.addPayment(card.id, user.id, '2026-02', { amountCents: 100 });
      const otherCard = await newCard(user);
      await expect(cardInvoices.removePayment(card.id, user.id, '2026-03', p.id)).rejects.toThrow(
        NotFoundException,
      );
      await expect(
        cardInvoices.removePayment(otherCard.id, user.id, '2026-02', p.id),
      ).rejects.toThrow(NotFoundException);
      await expect(
        cardInvoices.removeCharge(card.id, user.id, '2026-02', randomUUID()),
      ).rejects.toThrow(NotFoundException);
      await cardInvoices.removePayment(card.id, user.id, '2026-02', p.id);
    });

    it('cartão de outro usuário → 403; inexistente → 404', async () => {
      const foreign = await newCard(other);
      await expect(
        cardInvoices.addPayment(foreign.id, user.id, '2026-03', { amountCents: 100 }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        cardInvoices.addCharge(randomUUID(), user.id, '2026-03', { amountCents: 100 }),
      ).rejects.toThrow(NotFoundException);
      expect(await db.getRepository(InvoicePayment).countBy({ cardId: foreign.id })).toBe(0);
    });
  });

  describe('arquivar e reativar (D12)', () => {
    it('arquivado sai da lista, aparece com includeArchived e em GET /:id, aceita pagamento e reativa', async () => {
      const card = await newCard(user, 500);
      await buy(card, 100, '2026-02-20');

      await cards.archive(card.id, user.id);
      await cards.archive(card.id, user.id); // idempotente

      expect((await cards.findAllByUser(user.id)).map((c) => c.id)).not.toContain(card.id);
      const all = await cards.findAllByUser(user.id, { includeArchived: true });
      const archived = all.find((c) => c.id === card.id)!;
      expect(archived.archivedAt).toBeInstanceOf(Date);
      expect(archived).toMatchObject({
        creditLimitCents: 50000,
        outstandingCents: 10000,
        creditCents: 0,
        availableLimitCents: 40000,
      });

      const detail = await cards.findOneWithBalance(card.id, user.id);
      expect(detail.archivedAt).not.toBeNull();

      // Histórico e pagamentos continuam no arquivado
      await cardInvoices.addPayment(card.id, user.id, '2026-03', { amountCents: 10000 });
      expect(await balance(card.id)).toEqual({
        outstandingCents: 0,
        creditCents: 0,
        availableLimitCents: 50000,
      });

      const restored = await cards.restore(card.id, user.id);
      expect(restored.archivedAt).toBeNull();
      expect((await cards.findAllByUser(user.id)).map((c) => c.id)).toContain(card.id);
    });

    it('arquivar/reativar cartão de outro usuário → 403', async () => {
      const foreign = await newCard(other);
      await expect(cards.archive(foreign.id, user.id)).rejects.toThrow(ForbiddenException);
      await expect(cards.restore(foreign.id, user.id)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('D14: mudar closingDay/dueDay', () => {
    it('ajusta só parcelas de faturas não fechadas, mantendo o mês da fatura', async () => {
      const card = await newCard(user);
      // Compra 20/02 → 1ª fatura fecha 10/03 (já fechada hoje) e vence 17/03
      const tx = await buy(card, 300, '2026-02-20', 3);
      const closed = await buy(card, 50, '2026-01-20'); // fatura 2026-02, fechada

      const updated = await cards.update(card.id, user.id, { closingDay: 25, dueDay: 5 });
      expect(updated).toMatchObject({ closingDay: 25, dueDay: 5, outstandingCents: 35000 });

      expect(await datesOf(tx.id)).toEqual([
        ['2026-03-10', '2026-03-17'], // fechada: mantém
        ['2026-03-25', '2026-04-05'], // aberta: mesmo mês (04), novas datas
        ['2026-04-25', '2026-05-05'],
      ]);
      expect(await datesOf(closed.id)).toEqual([['2026-02-10', '2026-02-17']]);
    });

    it('fatura que fecha exatamente hoje conta como fechada (não é reagendada)', async () => {
      const card = await db.getRepository(CreditCard).save({
        name: 'Fecha hoje',
        brand: CardBrand.VISA,
        closingDay: 15,
        dueDay: 22,
        creditLimit: 1000,
        userId: user.id,
      });
      // Compra 20/02 → fecha 15/03 (= hoje) e vence 22/03; 2ª parcela fecha 15/04
      const tx = await buy(card, 200, '2026-02-20', 2);

      await cards.update(card.id, user.id, { closingDay: 20, dueDay: 27 });

      expect(await datesOf(tx.id)).toEqual([
        ['2026-03-15', '2026-03-22'],
        ['2026-04-20', '2026-04-27'],
      ]);
    });

    it('editar só o nome não mexe nas parcelas', async () => {
      const card = await newCard(user);
      const tx = await buy(card, 100, '2026-03-20');
      const before = await datesOf(tx.id);
      await cards.update(card.id, user.id, { name: 'Renomeado', closingDay: 10 });
      expect(await datesOf(tx.id)).toEqual(before);
    });
  });

  describe('carga em lote (InvoiceLedgerQuery)', () => {
    let batchUser: User;

    afterAll(async () => {
      if (batchUser) await db.getRepository(User).delete(batchUser.id);
    });

    it('3 cartões com parcelas, encargos e pagamentos: 5 consultas, formatos aceitos pela calculadora', async () => {
      batchUser = await newUser();
      const saved: CreditCard[] = [];
      for (const limit of [1000, 2000, 0]) saved.push(await newCard(batchUser, limit));
      for (const [i, card] of saved.entries()) {
        await transactions.create(batchUser.id, Plan.PREMIUM, {
          description: 'Lote',
          totalAmountCents: 10000 * (i + 1),
          date: '2026-02-20',
          type: TransactionType.VARIABLE,
          cardId: card.id,
        });
        await cardInvoices.addCharge(card.id, batchUser.id, '2026-03', { amountCents: 1000 });
        await cardInvoices.addPayment(card.id, batchUser.id, '2026-03', { amountCents: 3000 });
      }
      // dado de outro usuário não pode entrar no lote
      await cardInvoices.addPayment((await newCard(other)).id, other.id, '2026-03', {
        amountCents: 99900,
      });

      const spy = jest.spyOn(db, 'query');
      const result = await ledgers.loadLedgers(batchUser.id);
      // cartões + parcelas + encargos + pagamentos + datas gravadas por fatura (D31)
      expect(spy).toHaveBeenCalledTimes(5);
      spy.mockRestore();

      expect(result.size).toBe(3);
      expect(saved.map((c) => cardBalanceCents(result.get(c.id)!))).toEqual([
        { outstandingCents: 8000, creditCents: 0, availableLimitCents: 92000 },
        { outstandingCents: 18000, creditCents: 0, availableLimitCents: 182000 },
        { outstandingCents: 28000, creditCents: 0, availableLimitCents: null },
      ]);

      const ledger = result.get(saved[0].id)!;
      const charge = ledger.items.find((i) => i.kind === 'charge');
      expect(charge && charge.kind === 'charge' && charge.createdAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/,
      );
      expect(ledger.payments[0].paidOn).toBe(TODAY);
      expect(ledger.storedDates.get('2026-03')).toEqual({
        closingDate: '2026-03-10',
        dueDate: '2026-03-17',
      });

      // GET /cards usa a mesma carga em lote (sem N+1)
      const spy2 = jest.spyOn(db, 'query');
      const listed = await cards.findAllByUser(batchUser.id);
      expect(spy2.mock.calls.filter(([sql]) => /invoice_payments/.test(String(sql)))).toHaveLength(
        1,
      );
      spy2.mockRestore();
      expect(listed.map((c) => c.availableLimitCents).sort()).toEqual([182000, 92000, null].sort());
    });
  });

  describe('integridade no banco: o cartão do lançamento pertence ao mesmo usuário', () => {
    const inserts = {
      invoice_payments: (userId: string, cardId: string) =>
        db.query(
          `INSERT INTO invoice_payments (user_id, card_id, invoice_month, amount, paid_on)
           VALUES ($1, $2, '2026-03', 10, '2026-03-15')`,
          [userId, cardId],
        ),
      invoice_charges: (userId: string, cardId: string) =>
        db.query(
          `INSERT INTO invoice_charges (user_id, card_id, invoice_month, amount, description)
           VALUES ($1, $2, '2026-03', 10, 'IOF')`,
          [userId, cardId],
        ),
    };

    it.each([
      ['invoice_payments', 'FK_invoice_payments_card'],
      ['invoice_charges', 'FK_invoice_charges_card'],
    ] as const)(
      '%s: cartão de um usuário com user_id de outro → 23503 em %s; par correto → ok',
      async (table, fk) => {
        const mine = await newCard(user);
        const theirs = await newCard(other);

        for (const [userId, cardId] of [
          [other.id, mine.id],
          [user.id, theirs.id],
        ]) {
          const err: unknown = await inserts[table](userId, cardId).then(
            () => undefined,
            (e: unknown) => e,
          );
          expect(isForeignKeyViolation(err, fk)).toBe(true);
        }

        await expect(inserts[table](user.id, mine.id)).resolves.toBeDefined();
        const [{ n }] = await db.query(
          `SELECT count(*)::int AS n FROM ${table} WHERE card_id = ANY($1)`,
          [[mine.id, theirs.id]],
        );
        expect(n).toBe(1);
      },
    );
  });

  describe('concorrência', () => {
    it('pagamentos simultâneos no mesmo cartão entram todos e a soma fica correta', async () => {
      const card = await newCard(user, 1000);
      await buy(card, 500, '2026-02-20');

      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          cardInvoices.addPayment(card.id, user.id, '2026-03', { amountCents: 3000 }),
        ),
      );

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
      const rows = await db.getRepository(InvoicePayment).findBy({ cardId: card.id });
      expect(sumCents(rows, (p) => toCents(p.amount))).toBe(15000);
      expect(await balance(card.id)).toEqual({
        outstandingCents: 35000,
        creditCents: 0,
        availableLimitCents: 65000,
      });
    });
  });
});
