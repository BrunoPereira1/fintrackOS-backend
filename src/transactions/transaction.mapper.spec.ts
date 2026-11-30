import { TransactionMapper } from './transaction.mapper';
import { PaymentMethod, Transaction, TransactionType } from './entities/transaction.entity';
import { TransactionItem } from './entities/transaction-item.entity';
import { Installment, InstallmentStatus } from '../installments/entities/installment.entity';
import { CostSplit, SplitStatus } from '../splits/entities/cost-split.entity';
import { LedgerItemState } from '../invoices/invoice-ledger.calculator';

const CREATED = new Date('2026-01-01T00:00:00Z');
const UPDATED = new Date('2026-01-02T00:00:00Z');

// decimal e date chegam do Postgres como string
const tx = (over: Partial<Transaction> = {}): Transaction =>
  ({
    id: 'tx-1',
    description: 'Mercado',
    totalAmount: '1234567.89' as unknown as number,
    date: '2026-04-01' as unknown as Date,
    type: TransactionType.VARIABLE,
    category: 'Alimentação',
    paymentMethod: PaymentMethod.CREDIT_CARD,
    userId: 'user-1',
    cardId: 'card-1',
    items: [],
    installments: [],
    splits: [],
    createdAt: CREATED,
    updatedAt: UPDATED,
    ...over,
  }) as Transaction;

const installment = (over: Partial<Installment>): Installment =>
  ({
    id: 'inst-1',
    number: 1,
    totalInstallments: 2,
    amount: '0.29' as unknown as number,
    dueDate: '2026-05-17' as unknown as Date,
    closingDate: '2026-05-10' as unknown as Date,
    status: InstallmentStatus.PENDING,
    transactionId: 'tx-1',
    ...over,
  }) as Installment;

describe('TransactionMapper', () => {
  describe('toDto (resumo da listagem)', () => {
    it('total em centavos exatos, data YYYY-MM-DD, sem userId nem relações', () => {
      const dto = TransactionMapper.toDto(tx());

      expect(dto).toEqual({
        id: 'tx-1',
        description: 'Mercado',
        totalAmountCents: 123456789,
        date: '2026-04-01',
        type: TransactionType.VARIABLE,
        category: 'Alimentação',
        cardId: 'card-1',
        paymentMethod: PaymentMethod.CREDIT_CARD,
        createdAt: CREATED,
        updatedAt: UPDATED,
      });
      expect(dto).not.toHaveProperty('userId');
      expect(dto).not.toHaveProperty('items');
      expect(dto).not.toHaveProperty('installments');
      expect(dto).not.toHaveProperty('splits');
    });

    it('nulos presentes: category, cardId e paymentMethod (legado)', () => {
      const dto = TransactionMapper.toDto(
        tx({ category: null as unknown as string, cardId: null, paymentMethod: null }),
      );
      expect(dto).toHaveProperty('category', null);
      expect(dto).toHaveProperty('cardId', null);
      expect(dto).toHaveProperty('paymentMethod', null);
    });

    it('decimal com arredondamento binário ("0.29") → 29; número em memória (12.5) → 1250', () => {
      expect(TransactionMapper.toDto(tx({ totalAmount: '0.29' as never })).totalAmountCents).toBe(
        29,
      );
      expect(TransactionMapper.toDto(tx({ totalAmount: 12.5 })).totalAmountCents).toBe(1250);
    });

    it('data em memória (Date local, recém-criada) sai como YYYY-MM-DD do dia local', () => {
      const dto = TransactionMapper.toDto(tx({ date: new Date(2026, 0, 11) }));
      expect(dto.date).toBe('2026-01-11');
    });
  });

  describe('toDetailDto', () => {
    const items = [
      {
        id: 'item-1',
        name: 'Arroz',
        quantity: 2,
        unitPrice: '24.90' as unknown as number,
        transactionId: 'tx-1',
      } as TransactionItem,
    ];
    const splits = [
      {
        id: 'split-1',
        contactId: 'contact-1',
        contact: {
          id: 'contact-1',
          name: 'Ana',
          email: null,
          phone: '+5511999990000',
          userId: 'user-1',
        },
        assignedAmount: '10.10' as unknown as number,
        status: SplitStatus.PENDING,
        paidAt: null,
        transactionId: 'tx-1',
        itemId: null,
      } as unknown as CostSplit,
    ];
    const states = new Map<string, LedgerItemState>([
      ['inst-1', { status: 'paid', coveredAmount: 0.29, remainingAmount: 0 }],
      ['inst-2', { status: 'pending', coveredAmount: 0.1, remainingAmount: 0.19 }],
    ]);

    it('itens, parcelas (por número, com estado do razão) e splits tipados, tudo em centavos', () => {
      const dto = TransactionMapper.toDetailDto(
        tx({
          totalAmount: '0.58' as never,
          items,
          splits,
          installments: [
            installment({ id: 'inst-2', number: 2, dueDate: '2026-06-17' as never }),
            installment({ id: 'inst-1', number: 1 }),
          ],
        }),
        states,
      );

      expect(dto.totalAmountCents).toBe(58);
      expect(dto).not.toHaveProperty('userId');
      expect(dto.items).toEqual([
        { id: 'item-1', name: 'Arroz', quantity: 2, unitPriceCents: 2490 },
      ]);
      expect(dto.installments).toEqual([
        {
          id: 'inst-1',
          number: 1,
          totalInstallments: 2,
          amountCents: 29,
          dueDate: '2026-05-17',
          closingDate: '2026-05-10',
          status: 'paid',
          coveredAmountCents: 29,
          remainingAmountCents: 0,
        },
        {
          id: 'inst-2',
          number: 2,
          totalInstallments: 2,
          amountCents: 29,
          dueDate: '2026-06-17',
          closingDate: '2026-05-10',
          status: 'pending',
          coveredAmountCents: 10,
          remainingAmountCents: 19,
        },
      ]);
      expect(dto.splits).toEqual([
        {
          id: 'split-1',
          contactId: 'contact-1',
          contact: { id: 'contact-1', name: 'Ana', email: null },
          itemId: null,
          assignedAmountCents: 1010,
          status: SplitStatus.PENDING,
          paidAt: null,
        },
      ]);
    });

    it('relações ausentes viram listas vazias (nunca omitidas)', () => {
      const dto = TransactionMapper.toDetailDto(
        tx({
          items: undefined as never,
          installments: undefined as never,
          splits: undefined as never,
        }),
        new Map(),
      );
      expect(dto.items).toEqual([]);
      expect(dto.installments).toEqual([]);
      expect(dto.splits).toEqual([]);
    });

    it('parcela sem estado calculado é erro de programação (nunca inventa status)', () => {
      expect(() =>
        TransactionMapper.toDetailDto(tx({ installments: [installment({})] }), new Map()),
      ).toThrow(/inst-1/);
    });
  });
});
