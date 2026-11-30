import { randomUUID } from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DatabaseModule } from '../src/database/database.module';
import { ClockModule } from '../src/common/clock.module';
import { isForeignKeyViolation } from '../src/common/db-errors';
import { ErrorMessages } from '../src/common/constants/error-messages';
import { CardsModule } from '../src/cards/cards.module';
import { CardInvoicesService } from '../src/cards/card-invoices.service';
import { CardBrand, CreditCard } from '../src/cards/entities/credit-card.entity';
import { TransactionsModule } from '../src/transactions/transactions.module';
import { TransactionsService } from '../src/transactions/transactions.service';
import { TransactionType } from '../src/transactions/entities/transaction.entity';
import { Contact } from '../src/contacts/entities/contact.entity';
import { CostSplit, SplitStatus } from '../src/splits/entities/cost-split.entity';
import { Asset, AssetType } from '../src/assets/entities/asset.entity';
import { CardInvoiceDate } from '../src/invoices/entities/card-invoice-date.entity';
import { InvoicePayment } from '../src/invoices/entities/invoice-payment.entity';
import { InvoiceCharge } from '../src/invoices/entities/invoice-charge.entity';
import { User } from '../src/users/entities/user.entity';
import { Plan } from '../src/users/enums/plan.enum';
import { DocumentType } from '../src/users/enums/document-type.enum';
import { UsersService } from '../src/users/users.service';
import { TokenCacheService } from '../src/auth/token-cache.service';
import { FirebaseAdminService } from '../src/firebase/firebase-admin.service';
import { AccountPurgeQueue } from '../src/users/account-purge/account-purge.queue';

/**
 * D35–D39 contra o Postgres real: `deleteAccount` apaga o titular e toda a cascata, preserva
 * outro usuário, libera documento/e-mail e uma sessão residual cai em 23503 `FK_*_user`.
 * `UsersService` real + repositório real; fila (BullMQ), Firebase e cache de tokens são mocks
 * (nada conecta em Redis/Firebase). Requer migrations aplicadas (`make up && make migration-run`).
 */
describe('Exclusão de conta (e2e, banco real)', () => {
  let moduleRef: TestingModule;
  let db: DataSource;
  let users: UsersService;
  let transactions: TransactionsService;
  let cardInvoices: CardInvoicesService;
  let firebase: { disableAndRevoke: jest.Mock; deleteUser: jest.Mock };
  let queue: { schedule: jest.Mock };
  let userA: User;
  let userB: User;
  let userC: User | undefined;
  let txA: string;
  let txB: string;
  let cardB: string;
  let archivedCardA: string;

  const document = '52998224725'; // CPF válido
  const emailA = `e2e-${randomUUID()}@test.local`;
  const uidA = `e2e-${randomUUID()}`;

  const count = async (table: string, column: string, ids: string[]): Promise<number> => {
    const [row] = await db.query(
      `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = ANY($1::uuid[])`,
      [ids],
    );
    return row.n;
  };

  beforeAll(async () => {
    firebase = {
      disableAndRevoke: jest.fn().mockResolvedValue(undefined),
      deleteUser: jest.fn().mockResolvedValue(undefined),
    };
    queue = { schedule: jest.fn().mockResolvedValue(undefined) };
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        ClockModule,
        DatabaseModule,
        TypeOrmModule.forFeature([User]),
        CardsModule,
        TransactionsModule,
      ],
      providers: [
        UsersService,
        { provide: FirebaseAdminService, useValue: firebase },
        { provide: AccountPurgeQueue, useValue: queue },
        { provide: TokenCacheService, useValue: { invalidateAllSessions: jest.fn() } },
      ],
    }).compile();
    db = moduleRef.get(DataSource);
    users = moduleRef.get(UsersService);
    transactions = moduleRef.get(TransactionsService);
    cardInvoices = moduleRef.get(CardInvoicesService);

    const userRepo = db.getRepository(User);
    userA = await userRepo.save({
      firebaseUid: uidA,
      email: emailA,
      plan: Plan.PREMIUM,
      documentType: DocumentType.CPF,
      document,
    });
    userB = await userRepo.save({
      firebaseUid: `e2e-${randomUUID()}`,
      email: `e2e-${randomUUID()}@test.local`,
      plan: Plan.PREMIUM,
    });

    // --- titular A: tudo o que referencia users ---
    const cardRepo = db.getRepository(CreditCard);
    const mk = (userId: string, archived: boolean) =>
      cardRepo.save({
        name: 'Cartão e2e',
        brand: CardBrand.VISA,
        closingDay: 25,
        dueDay: 5,
        creditLimit: 1000,
        userId,
        archivedAt: archived ? new Date() : null,
      });
    const active = await mk(userA.id, false);
    archivedCardA = (await mk(userA.id, true)).id;
    await cardInvoices.addPayment(active.id, userA.id, '2027-01', { amountCents: 1000 });
    await cardInvoices.addCharge(active.id, userA.id, '2027-01', { amountCents: 500 });
    // Cartão arquivado: o service recusa escrita (D12), então o histórico é semeado direto —
    // a cascata da exclusão de conta precisa apagá-lo também (exceção ao D12, D35).
    await db.getRepository(InvoicePayment).save({
      userId: userA.id,
      cardId: archivedCardA,
      invoiceMonth: '2026-10',
      amount: 7,
      paidOn: '2026-10-05',
    });
    await db.getRepository(InvoiceCharge).save({
      userId: userA.id,
      cardId: archivedCardA,
      invoiceMonth: '2026-10',
      amount: 3,
      description: null,
    });
    for (const cardId of [active.id, archivedCardA]) {
      await db.getRepository(CardInvoiceDate).save({
        userId: userA.id,
        cardId,
        invoiceMonth: '2026-12',
        closingDate: '2026-11-25',
        dueDate: '2026-12-05',
      });
    }
    const tx = await transactions.create(userA.id, Plan.PREMIUM, {
      description: 'Compra parcelada',
      totalAmountCents: 10000,
      date: '2026-11-10',
      type: TransactionType.VARIABLE,
      cardId: active.id,
      installmentsCount: 2,
      items: [{ name: 'Item', quantity: 1, unitPriceCents: 10000 }],
    });
    txA = tx.id;
    const contact = await db.getRepository(Contact).save({ name: 'Fulano', userId: userA.id });
    await db.getRepository(CostSplit).save({
      contactId: contact.id,
      assignedAmount: 50,
      status: SplitStatus.PENDING,
      transactionId: tx.id,
    });
    await db.getRepository(Asset).save({
      name: 'PETR4',
      type: AssetType.STOCKS,
      averagePrice: 10,
      currentQuantity: 1,
      acquisitionDate: new Date('2026-01-01'),
      userId: userA.id,
    });

    // --- usuário B: um cartão e uma transação ---
    cardB = (await mk(userB.id, false)).id;
    txB = (
      await transactions.create(userB.id, Plan.PREMIUM, {
        description: 'Compra de B',
        totalAmountCents: 1000,
        date: '2026-11-10',
        type: TransactionType.VARIABLE,
        cardId: cardB,
      })
    ).id;
  });

  afterAll(async () => {
    if (db) {
      if (userB) await db.getRepository(User).delete(userB.id);
      if (userC) await db.getRepository(User).delete(userC.id);
      if (userA) await db.getRepository(User).delete(userA.id); // no-op se a exclusão funcionou
    }
    await moduleRef?.close();
  });

  const USER_TABLES = [
    'credit_cards',
    'transactions',
    'contacts',
    'invoice_payments',
    'invoice_charges',
    'card_invoice_dates',
    'assets',
  ];
  // tabelas filhas sem user_id: contadas pela transação do titular
  const TX_CHILD_TABLES = ['installments', 'transaction_items', 'cost_splits'];
  // histórico do cartão arquivado (exceção ao D12)
  const ARCHIVED_CARD_TABLES = ['invoice_payments', 'invoice_charges', 'card_invoice_dates'];

  it('deleteAccount(A) → deleted; nenhuma linha de A em nenhuma tabela; B intacto', async () => {
    const aId = userA.id;

    // Pré-condição: o seed populou toda tabela verificada depois (senão "0 linhas" não prova nada)
    expect(await count('users', 'id', [aId])).toBe(1);
    expect(await count('credit_cards', 'user_id', [aId])).toBeGreaterThanOrEqual(2);
    for (const table of USER_TABLES) {
      expect([table, (await count(table, 'user_id', [aId])) > 0]).toEqual([table, true]);
    }
    for (const table of TX_CHILD_TABLES) {
      expect([table, (await count(table, 'transaction_id', [txA])) > 0]).toEqual([table, true]);
    }
    for (const table of ARCHIVED_CARD_TABLES) {
      expect([table, (await count(table, 'card_id', [archivedCardA])) > 0]).toEqual([table, true]);
    }

    await expect(users.deleteAccount({ id: aId, firebaseUid: uidA })).resolves.toBe('deleted');

    expect(firebase.disableAndRevoke).toHaveBeenCalledWith(uidA);
    expect(firebase.deleteUser).toHaveBeenCalledWith(uidA);
    expect(queue.schedule).toHaveBeenCalledWith({ userId: aId, firebaseUid: uidA });

    expect(await count('users', 'id', [aId])).toBe(0);
    for (const table of USER_TABLES) {
      expect([table, await count(table, 'user_id', [aId])]).toEqual([table, 0]);
    }
    for (const table of TX_CHILD_TABLES) {
      expect([table, await count(table, 'transaction_id', [txA])]).toEqual([table, 0]);
    }
    for (const table of ARCHIVED_CARD_TABLES) {
      expect([table, await count(table, 'card_id', [archivedCardA])]).toEqual([table, 0]);
    }

    // B intacto
    expect(await count('users', 'id', [userB.id])).toBe(1);
    expect(await count('credit_cards', 'id', [cardB])).toBe(1);
    expect(await count('transactions', 'id', [txB])).toBe(1);
  });

  it('o mesmo documento e e-mail ficam livres: novo usuário é criado logo depois', async () => {
    await expect(users.assertDocumentAvailable(document)).resolves.toBeUndefined();
    userC = await users.findOrCreate({
      firebaseUid: `e2e-${randomUUID()}`,
      email: emailA,
      documentType: DocumentType.CPF,
      document,
    });
    expect(userC.id).not.toBe(userA.id);
    expect(userC.email).toBe(emailA);
  });

  it('sessão residual de A: criar transação cai em 23503 FK_*_user (o filtro D39 converte em 401)', async () => {
    const err: unknown = await transactions
      .create(userA.id, Plan.PREMIUM, {
        description: 'Fantasma',
        totalAmountCents: 100,
        date: '2026-11-10',
        type: TransactionType.VARIABLE,
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(isForeignKeyViolation(err)).toBe(true);
    const constraint = (err as { driverError?: { constraint?: string } }).driverError?.constraint;
    expect(constraint).toMatch(/^FK_[a-z_]+_user$/);
    expect(await count('users', 'id', [userA.id])).toBe(0);
  });

  it('sessão residual de A: PATCH /users/me (updateProfile) → 401 e o usuário NÃO é recriado', async () => {
    await expect(users.updateProfile(userA.id, { displayName: 'Fantasma' })).rejects.toThrow(
      new UnauthorizedException(ErrorMessages.INVALID_TOKEN),
    );
    expect(await count('users', 'id', [userA.id])).toBe(0);
    const [{ n }] = await db.query(`SELECT count(*)::int AS n FROM users WHERE firebase_uid = $1`, [
      uidA,
    ]);
    expect(n).toBe(0);
  });
});
