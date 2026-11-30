import { SplitMapper } from './split.mapper';
import { CostSplit, SplitStatus } from './entities/cost-split.entity';

describe('SplitMapper', () => {
  it('expõe só id/nome/e-mail do contato (sem telefone, userId ou timestamps)', () => {
    const paidAt = new Date('2026-04-01T12:00:00Z');
    const split = {
      id: 'split-1',
      contactId: 'contact-1',
      contact: {
        id: 'contact-1',
        name: 'João',
        email: 'joao@email.com',
        phone: '11 99999-0000',
        userId: 'user-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      assignedAmount: '50.00',
      status: SplitStatus.PAID,
      paidAt,
      transactionId: 'tx-1',
      itemId: null,
    } as unknown as CostSplit;

    expect(SplitMapper.toDto(split)).toEqual({
      id: 'split-1',
      contactId: 'contact-1',
      contact: { id: 'contact-1', name: 'João', email: 'joao@email.com' },
      assignedAmountCents: 5000,
      status: SplitStatus.PAID,
      paidAt,
      transactionId: 'tx-1',
      itemId: null,
    });
    expect(SplitMapper.toDto(split)).not.toHaveProperty('assignedAmount');
    expect(SplitMapper.toDto(split)).not.toHaveProperty('userId');
  });

  it('toTransactionDto (embutido no detalhe da transação): centavos exatos, contato resumido, sem transactionId', () => {
    const paidAt = new Date('2026-04-01T12:00:00Z');
    const split = {
      id: 'split-1',
      contactId: 'contact-1',
      contact: {
        id: 'contact-1',
        name: 'João',
        email: null,
        phone: '11 99999-0000',
        userId: 'user-1',
      },
      assignedAmount: '1234567.89',
      status: SplitStatus.PAID,
      paidAt,
      transactionId: 'tx-1',
      itemId: 'item-1',
    } as unknown as CostSplit;

    const dto = SplitMapper.toTransactionDto(split);

    expect(dto).toEqual({
      id: 'split-1',
      contactId: 'contact-1',
      contact: { id: 'contact-1', name: 'João', email: null },
      itemId: 'item-1',
      assignedAmountCents: 123456789,
      status: SplitStatus.PAID,
      paidAt,
    });
    expect(dto).not.toHaveProperty('transactionId');
    expect(
      SplitMapper.toTransactionDto({ ...split, assignedAmount: '0.29' } as unknown as CostSplit)
        .assignedAmountCents,
    ).toBe(29);
  });

  it('converte assignedAmount (decimal string do Postgres) em centavos exatos, sem erro de float', () => {
    const base = { contact: { id: 'c', name: 'A', email: null } } as unknown as CostSplit;
    const cents = (v: string | number) =>
      SplitMapper.toDto({ ...base, assignedAmount: v } as unknown as CostSplit).assignedAmountCents;
    expect(cents('0.10')).toBe(10);
    expect(cents('0.29')).toBe(29);
    expect(cents('1234.57')).toBe(123457);
    expect(cents('1234567.89')).toBe(123456789);
    expect(cents(75.5)).toBe(7550);
  });
});
