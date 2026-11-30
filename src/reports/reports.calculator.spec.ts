import { InstallmentStatus } from '../installments/installment-status.enum';
import { PaymentMethod } from '../transactions/entities/transaction.entity';
import { sumCents } from '../common/money';
import {
  buildCardLedger,
  buildInvoiceView,
  LedgerItemState,
} from '../invoices/invoice-ledger.calculator';
import {
  buildInvoice,
  buildMonthlySummary,
  monthRange,
  SummaryChargeRow,
  SummaryInstallmentRow,
  SummaryTransactionRow,
} from './reports.calculator';

/** Todo valor numérico de um campo `...Cents` (em qualquer profundidade) é inteiro. */
function expectCentsAreIntegers(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(expectCentsAreIntegers);
  if (value === null || typeof value !== 'object') return;
  for (const [key, v] of Object.entries(value)) {
    if (key.endsWith('Cents') && v !== null) expect(Number.isInteger(v)).toBe(true);
    expectCentsAreIntegers(v);
  }
}

describe('reports.calculator', () => {
  describe('monthRange', () => {
    it('devolve o primeiro dia do mês e o primeiro dia do mês seguinte (exclusivo)', () => {
      expect(monthRange('2026-02')).toEqual({ start: '2026-02-01', endExclusive: '2026-03-01' });
    });

    it('atravessa o ano em dezembro', () => {
      expect(monthRange('2026-12')).toEqual({ start: '2026-12-01', endExclusive: '2027-01-01' });
    });
  });

  describe('buildInvoice (visão do razão + dados descritivos)', () => {
    const ledger = buildCardLedger({
      card: { closingDay: 10, dueDay: 17, creditLimit: 1000 },
      installments: [
        {
          id: 'i1',
          transactionId: 't1',
          transactionCreatedAt: '2026-02-01T12:00:00.123456Z',
          number: 2,
          amount: '60.00',
          dueDate: '2026-03-17',
          closingDate: '2026-03-10',
        },
      ],
      charges: [
        {
          id: 'ch1',
          invoiceMonth: '2026-03',
          amount: '5.00',
          createdAt: '2026-03-12T09:30:00.654321Z',
        },
      ],
      payments: [{ id: 'p1', invoiceMonth: '2026-03', amount: '40.00', paidOn: '2026-03-18' }],
      today: '2026-03-20',
    });
    const view = buildInvoiceView(ledger, '2026-03');

    it('junta cartão, totais do razão, itens com descrição e encargos com descrição', () => {
      const invoice = buildInvoice({
        card: { id: 'card-1', name: 'Nubank' },
        view,
        details: new Map([
          [
            'i1',
            {
              installmentId: 'i1',
              description: 'Geladeira',
              category: 'Casa',
              purchaseDate: '2026-01-20',
              totalInstallments: 3,
            },
          ],
        ]),
        chargeDescriptions: new Map([['ch1', 'Juros']]),
      });

      expect(invoice).toMatchObject({
        cardId: 'card-1',
        cardName: 'Nubank',
        month: '2026-03',
        closingDate: '2026-03-10',
        dueDate: '2026-03-17',
        status: 'partially_paid',
        previousBalanceCents: 0,
        installmentsTotalCents: 6000,
        chargesTotalCents: 500,
        paymentsTotalCents: 4000,
        coveredAmountCents: 4000,
        remainingCents: 2500,
        amountDueCents: 2500,
      });
      expect(invoice.items).toEqual([
        {
          installmentId: 'i1',
          transactionId: 't1',
          description: 'Geladeira',
          category: 'Casa',
          purchaseDate: '2026-01-20',
          number: 2,
          totalInstallments: 3,
          amountCents: 6000,
          dueDate: '2026-03-17',
          closingDate: '2026-03-10',
          status: 'overdue',
          coveredAmountCents: 4000,
          remainingAmountCents: 2000,
        },
      ]);
      expect(invoice.charges).toEqual([
        {
          id: 'ch1',
          amountCents: 500,
          description: 'Juros',
          createdAt: '2026-03-12T09:30:00.654Z',
          status: 'overdue',
          coveredAmountCents: 0,
          remainingAmountCents: 500,
        },
      ]);
      expect(invoice.payments).toEqual([
        { id: 'p1', amountCents: 4000, paidOn: '2026-03-18', paidLate: true },
      ]);
    });

    it('encargo sem descrição → null', () => {
      const invoice = buildInvoice({
        card: { id: 'card-1', name: 'Nubank' },
        view,
        details: new Map(),
        chargeDescriptions: new Map(),
      });
      expect(invoice.charges[0].description).toBeNull();
    });

    it('centavos exatos (0.29, 1234567.89), sem campo em reais; amountDue = previousBalance + remaining', () => {
      const big = buildCardLedger({
        card: { closingDay: 10, dueDay: 17, creditLimit: 99999999 },
        installments: [
          {
            id: 'a',
            transactionId: 't1',
            transactionCreatedAt: '2026-01-01T12:00:00.000001Z',
            number: 1,
            amount: '0.29',
            dueDate: '2026-02-17',
            closingDate: '2026-02-10',
          },
          {
            id: 'b',
            transactionId: 't2',
            transactionCreatedAt: '2026-02-01T12:00:00.000001Z',
            number: 1,
            amount: '1234567.89',
            dueDate: '2026-03-17',
            closingDate: '2026-03-10',
          },
        ],
        charges: [],
        payments: [{ id: 'p', invoiceMonth: '2026-03', amount: '0.58', paidOn: '2026-03-18' }],
        today: '2026-03-20',
      });
      const invoice = buildInvoice({
        card: { id: 'card-1', name: 'Nubank' },
        view: buildInvoiceView(big, '2026-03'),
        details: new Map(),
        chargeDescriptions: new Map(),
      });

      // FIFO: os 0.58 cobrem fevereiro (0.29) e 0.29 de março
      expect(invoice).toMatchObject({
        previousBalanceCents: 0,
        installmentsTotalCents: 123456789,
        paymentsTotalCents: 58,
        coveredAmountCents: 29,
        remainingCents: 123456760,
        amountDueCents: 123456760,
      });
      expect(invoice.amountDueCents).toBe(invoice.previousBalanceCents + invoice.remainingCents);
      expect(invoice.items[0]).toMatchObject({
        amountCents: 123456789,
        coveredAmountCents: 29,
        remainingAmountCents: 123456760,
      });
      for (const old of ['previousBalance', 'remaining', 'amountDue', 'paymentsTotal']) {
        expect(invoice).not.toHaveProperty(old);
      }
      expect(invoice.items[0]).not.toHaveProperty('amount');
      expect(invoice.payments[0]).not.toHaveProperty('amount');
      expectCentsAreIntegers(invoice);
    });
  });

  describe('buildMonthlySummary (regime de caixa)', () => {
    const inst = (over: Partial<SummaryInstallmentRow>): SummaryInstallmentRow => ({
      id: 'i',
      amount: '100.00',
      status: InstallmentStatus.PENDING,
      dueDate: '2026-03-17',
      category: 'Casa',
      cardId: 'card-1',
      cardName: 'Nubank',
      ...over,
    });
    const tx = (over: Partial<SummaryTransactionRow>): SummaryTransactionRow => ({
      totalAmount: '50.00',
      category: 'Mercado',
      paymentMethod: PaymentMethod.PIX,
      ...over,
    });
    const state = (
      status: LedgerItemState['status'],
      coveredAmount: number,
      remainingAmount: number,
    ): LedgerItemState => ({ status, coveredAmount, remainingAmount });
    const base = {
      month: '2026-03',
      today: '2026-03-20',
      installmentStates: new Map<string, LedgerItemState>(),
      charges: [] as SummaryChargeRow[],
      invoicePayments: [],
      transactions: [] as SummaryTransactionRow[],
      installments: [] as SummaryInstallmentRow[],
      receivablesPending: null,
    };

    it('parcelas por valor derivado: coberta, parcialmente coberta, vencida e órfã gravada', () => {
      const summary = buildMonthlySummary({
        ...base,
        installments: [
          // status gravado de cartão é ignorado: vale o razão
          inst({ id: 'a', amount: '100.00', status: InstallmentStatus.PAID }),
          inst({ id: 'b', amount: '33.33', category: 'Mercado' }),
          inst({
            id: 'c',
            amount: '0.10',
            dueDate: '2026-03-25',
            category: null,
            cardId: 'card-2',
            cardName: 'Inter',
          }),
          // órfã legada (cartão removido): status gravado
          inst({
            id: 'd',
            amount: '9.90',
            cardId: null,
            cardName: null,
            status: InstallmentStatus.PAID,
          }),
          inst({ id: 'e', amount: '1.00', cardId: null, cardName: null, dueDate: '2026-03-01' }),
        ],
        installmentStates: new Map([
          ['a', state('overdue', 0, 100)],
          ['b', state('overdue', 13.33, 20)], // parcialmente coberta
          ['c', state('paid', 0.1, 0)],
        ]),
        transactions: [tx({ totalAmount: '50.00' }), tx({ totalAmount: '0.20', category: null })],
      });

      expect(summary.totals).toEqual({
        spentCents: 19453,
        cardInstallmentsCents: 14433,
        cardChargesCents: 0,
        upfrontCents: 5020,
      });
      // pago = 13.33 + 0.10 + 9.90; não coberto = 100 + 20 + 1; vencido = tudo não coberto
      expect(summary.installments).toEqual({
        paidCents: 2333,
        pendingCents: 12100,
        overdueCents: 12100,
      });
      expect(summary.byCategory).toEqual([
        { category: 'Casa', amountCents: 11090 },
        { category: 'Mercado', amountCents: 8333 },
        { category: null, amountCents: 30 },
      ]);
      expect(summary.byCard).toEqual([
        { cardId: 'card-1', cardName: 'Nubank', amountCents: 13333 },
        { cardId: null, cardName: null, amountCents: 1090 },
        { cardId: 'card-2', cardName: 'Inter', amountCents: 10 },
      ]);
      expect(summary.receivablesPendingCents).toBeNull();
    });

    it('cardCharges: encargos do mês entram em spent e byCard, não em byCategory (D23)', () => {
      const summary = buildMonthlySummary({
        ...base,
        installments: [inst({ id: 'a', amount: '100.00' })],
        installmentStates: new Map([['a', state('pending', 0, 100)]]),
        charges: [
          { cardId: 'card-1', cardName: 'Nubank', invoiceMonth: '2026-03', amount: '12.34' },
          { cardId: 'card-3', cardName: 'Só encargo', invoiceMonth: '2026-03', amount: '0.01' },
          { cardId: 'card-1', cardName: 'Nubank', invoiceMonth: '2026-04', amount: '999.00' }, // outro mês
        ],
        transactions: [tx({ totalAmount: '10.00' })],
      });

      expect(summary.totals).toEqual({
        spentCents: 12235,
        cardInstallmentsCents: 10000,
        cardChargesCents: 1235,
        upfrontCents: 1000,
      });
      expect(summary.byCard).toEqual([
        { cardId: 'card-1', cardName: 'Nubank', amountCents: 11234 },
        { cardId: 'card-3', cardName: 'Só encargo', amountCents: 1 },
      ]);
      expect(sumCents(summary.byCategory, (g) => g.amountCents)).toBe(
        summary.totals.spentCents - summary.totals.cardChargesCents,
      );
      // encargo não é parcela
      expect(summary.installments).toEqual({ paidCents: 0, pendingCents: 10000, overdueCents: 0 });
    });

    it('paidInMonth: pagamentos de fatura com paidOn no mês (legado null fora) + à vista', () => {
      const summary = buildMonthlySummary({
        ...base,
        invoicePayments: [
          { amount: '100.00', paidOn: '2026-03-01' },
          { amount: '0.01', paidOn: '2026-03-31' },
          { amount: '50.00', paidOn: '2026-02-28' }, // fora
          { amount: '70.00', paidOn: '2026-04-01' }, // fora
          { amount: '999.00', paidOn: null }, // legado (D22)
        ],
        transactions: [tx({ totalAmount: '20.00' })],
      });
      expect(summary.paidInMonthCents).toBe(12001);
      // pagamento não é gasto
      expect(summary.totals.spentCents).toBe(2000);
    });

    it('byPaymentMethod: só transações à vista, agrupadas em centavos, null = legado', () => {
      const summary = buildMonthlySummary({
        ...base,
        installments: [inst({ amount: '999.00' })], // parcelas de cartão não entram
        transactions: [
          tx({ totalAmount: '0.10', paymentMethod: PaymentMethod.PIX }),
          tx({ totalAmount: '0.20', paymentMethod: PaymentMethod.PIX }),
          tx({ totalAmount: '80.00', paymentMethod: PaymentMethod.CASH }),
          tx({ totalAmount: '12.00', paymentMethod: null }),
          tx({ totalAmount: '7.50', paymentMethod: PaymentMethod.BOLETO }),
          tx({ totalAmount: '5.00', paymentMethod: null }),
        ],
      });

      expect(summary.totals.upfrontCents).toBe(10480);
      expect(summary.byPaymentMethod).toEqual([
        { paymentMethod: PaymentMethod.CASH, amountCents: 8000 },
        { paymentMethod: null, amountCents: 1700 },
        { paymentMethod: PaymentMethod.BOLETO, amountCents: 750 },
        { paymentMethod: PaymentMethod.PIX, amountCents: 30 },
      ]);
      expect(sumCents(summary.byPaymentMethod, (g) => g.amountCents)).toBe(
        summary.totals.upfrontCents,
      );
    });

    it('mês sem movimento devolve zeros e listas vazias', () => {
      const summary = buildMonthlySummary({ ...base, receivablesPending: ['10.00', '5.50'] });
      expect(summary.totals).toEqual({
        spentCents: 0,
        cardInstallmentsCents: 0,
        cardChargesCents: 0,
        upfrontCents: 0,
      });
      expect(summary.installments).toEqual({ paidCents: 0, pendingCents: 0, overdueCents: 0 });
      expect(summary.paidInMonthCents).toBe(0);
      expect(summary.byCategory).toEqual([]);
      expect(summary.byPaymentMethod).toEqual([]);
      expect(summary.byCard).toEqual([]);
      expect(summary.receivablesPendingCents).toBe(1550);
    });

    it('invariantes em centavos exatos: spent, byCategory, byCard e byPaymentMethod fecham', () => {
      // valores com representação binária ruim (0.29, 0.1 + 0.2, 1234567.89) em todos os baldes
      const summary = buildMonthlySummary({
        ...base,
        installments: [
          inst({ id: 'a', amount: '0.29', category: 'Casa' }),
          inst({ id: 'b', amount: '1234567.89', category: null, cardId: 'card-2' }),
          inst({ id: 'c', amount: '0.10', cardId: null, cardName: null, category: 'Casa' }),
          inst({ id: 'd', amount: '33.33', category: 'Mercado' }),
        ],
        installmentStates: new Map([
          ['a', state('paid', 0.29, 0)],
          ['b', state('pending', 0.01, 1234567.88)],
          ['d', state('overdue', 11.11, 22.22)],
        ]),
        charges: [
          { cardId: 'card-1', cardName: 'Nubank', invoiceMonth: '2026-03', amount: '0.07' },
          { cardId: 'card-9', cardName: 'Só encargo', invoiceMonth: '2026-03', amount: '12.34' },
        ],
        transactions: [
          tx({ totalAmount: '0.10', paymentMethod: PaymentMethod.PIX, category: null }),
          tx({ totalAmount: '0.20', paymentMethod: PaymentMethod.PIX }),
          tx({ totalAmount: '0.29', paymentMethod: null, category: 'Casa' }),
          tx({ totalAmount: '1234567.89', paymentMethod: PaymentMethod.CASH }),
        ],
        receivablesPending: ['0.29', '1234567.89'],
      });
      const { totals } = summary;

      expect(totals).toEqual({
        spentCents: 246918250,
        cardInstallmentsCents: 123460161,
        cardChargesCents: 1241,
        upfrontCents: 123456848,
      });
      expect(totals.spentCents).toBe(
        totals.cardInstallmentsCents + totals.cardChargesCents + totals.upfrontCents,
      );
      expect(sumCents(summary.byPaymentMethod, (g) => g.amountCents)).toBe(totals.upfrontCents);
      expect(sumCents(summary.byCategory, (g) => g.amountCents)).toBe(
        totals.spentCents - totals.cardChargesCents,
      );
      expect(sumCents(summary.byCard, (g) => g.amountCents)).toBe(
        totals.cardInstallmentsCents + totals.cardChargesCents,
      );
      // parcelas por valor: coberto + não coberto = cardInstallments (órfã 'c' pendente gravada)
      expect(summary.installments.paidCents + summary.installments.pendingCents).toBe(
        totals.cardInstallmentsCents,
      );
      expect(summary.receivablesPendingCents).toBe(123456818);
      expectCentsAreIntegers(summary);
    });

    it('sem campos em reais na resposta', () => {
      const summary = buildMonthlySummary({
        ...base,
        installments: [inst({ id: 'a' })],
        transactions: [tx({})],
        receivablesPending: [],
      });
      expect(summary).not.toHaveProperty('paidInMonth');
      expect(summary).not.toHaveProperty('receivablesPending');
      expect(summary.totals).not.toHaveProperty('spent');
      expect(summary.installments).not.toHaveProperty('paid');
      expect(summary.byCategory[0]).not.toHaveProperty('amount');
      expect(summary.byCard[0]).not.toHaveProperty('amount');
      expect(summary.byPaymentMethod[0]).not.toHaveProperty('amount');
      expect(summary.receivablesPendingCents).toBe(0);
    });
  });
});
