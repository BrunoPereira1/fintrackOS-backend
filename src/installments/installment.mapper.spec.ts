import { InstallmentMapper, InstallmentView } from './installment.mapper';
import { Installment, InstallmentStatus } from './entities/installment.entity';

const installment = (over: Partial<Installment> = {}): Installment =>
  ({
    id: 'inst-1',
    number: 3,
    totalInstallments: 10,
    amount: '1234567.89' as unknown as number, // decimal chega como string
    dueDate: '2026-05-17' as unknown as Date,
    closingDate: '2026-05-10' as unknown as Date,
    status: InstallmentStatus.PENDING,
    transactionId: 'tx-1',
    ...over,
  }) as Installment;

describe('InstallmentMapper.toTransactionDto', () => {
  it('valores em centavos exatos, datas YYYY-MM-DD e status do estado derivado', () => {
    const dto = InstallmentMapper.toTransactionDto(installment(), {
      status: 'overdue',
      coveredAmount: 1000.1,
      remainingAmount: 1233567.79,
    });

    expect(dto).toEqual({
      id: 'inst-1',
      number: 3,
      totalInstallments: 10,
      amountCents: 123456789,
      dueDate: '2026-05-17',
      closingDate: '2026-05-10',
      status: 'overdue',
      coveredAmountCents: 100010,
      remainingAmountCents: 123356779,
    });
    expect(dto).not.toHaveProperty('transactionId');
  });

  it('datas em memória (Date local) saem como o dia local', () => {
    const dto = InstallmentMapper.toTransactionDto(
      installment({ dueDate: new Date(2026, 1, 17), closingDate: new Date(2026, 1, 10) }),
      { status: 'pending', coveredAmount: 0, remainingAmount: 0.29 },
    );
    expect(dto.dueDate).toBe('2026-02-17');
    expect(dto.closingDate).toBe('2026-02-10');
    expect(dto.remainingAmountCents).toBe(29);
  });
});

describe('InstallmentMapper.toDto', () => {
  const view = (over: Partial<InstallmentView> = {}): InstallmentView => ({
    id: 'inst-1',
    number: 3,
    totalInstallments: 10,
    amount: 1234567.89, // visão do service: reais (cálculo inalterado); o mapper converte
    dueDate: '2026-05-17',
    closingDate: '2026-05-10',
    transactionId: 'tx-1',
    cardId: 'card-1',
    status: 'overdue',
    coveredAmount: 1000.1,
    remainingAmount: 1233567.79,
    ...over,
  });

  it('centavos exatos nos três valores, datas YYYY-MM-DD, cardId e transactionId preservados', () => {
    expect(InstallmentMapper.toDto(view())).toEqual({
      id: 'inst-1',
      number: 3,
      totalInstallments: 10,
      amountCents: 123456789,
      dueDate: '2026-05-17',
      closingDate: '2026-05-10',
      transactionId: 'tx-1',
      cardId: 'card-1',
      status: 'overdue',
      coveredAmountCents: 100010,
      remainingAmountCents: 123356779,
    });
  });

  it('órfã: cardId null sempre presente; sem campos em reais nem userId', () => {
    const dto = InstallmentMapper.toDto(
      view({ cardId: null, amount: 0.29, coveredAmount: 0, remainingAmount: 0.29 }),
    );
    expect(dto).toHaveProperty('cardId', null);
    expect(dto.amountCents).toBe(29);
    expect(dto.remainingAmountCents).toBe(29);
    for (const old of ['amount', 'coveredAmount', 'remainingAmount', 'userId']) {
      expect(dto).not.toHaveProperty(old);
    }
  });
});
