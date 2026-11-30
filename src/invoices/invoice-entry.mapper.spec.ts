import { InvoiceChargeMapper, InvoicePaymentMapper } from './invoice-entry.mapper';
import { InvoicePayment } from './entities/invoice-payment.entity';
import { InvoiceCharge } from './entities/invoice-charge.entity';

const CREATED = new Date('2026-03-15T12:00:00Z');

// decimal chega do Postgres como string
const payment = (over: Partial<InvoicePayment> = {}): InvoicePayment =>
  ({
    id: 'p1',
    userId: 'user-uuid-1',
    cardId: 'card-uuid-1',
    invoiceMonth: '2026-03',
    amount: '1234567.89' as unknown as number,
    paidOn: '2026-03-15',
    createdAt: CREATED,
    ...over,
  }) as InvoicePayment;

const charge = (over: Partial<InvoiceCharge> = {}): InvoiceCharge =>
  ({
    id: 'c1',
    userId: 'user-uuid-1',
    cardId: 'card-uuid-1',
    invoiceMonth: '2026-03',
    amount: '0.29' as unknown as number,
    description: 'IOF',
    createdAt: CREATED,
    ...over,
  }) as InvoiceCharge;

describe('InvoicePaymentMapper', () => {
  it('amountCents exato, sem userId, com todos os campos', () => {
    const dto = InvoicePaymentMapper.toDto(payment());
    expect(dto).toEqual({
      id: 'p1',
      cardId: 'card-uuid-1',
      invoiceMonth: '2026-03',
      amountCents: 123456789,
      paidOn: '2026-03-15',
      createdAt: CREATED,
    });
    expect(dto).not.toHaveProperty('userId');
  });

  it('paidOn null presente', () => {
    expect(InvoicePaymentMapper.toDto(payment({ paidOn: null }))).toHaveProperty('paidOn', null);
  });
});

describe('InvoiceChargeMapper', () => {
  it('amountCents exato ("0.29" → 29), sem userId, com todos os campos', () => {
    const dto = InvoiceChargeMapper.toDto(charge());
    expect(dto).toEqual({
      id: 'c1',
      cardId: 'card-uuid-1',
      invoiceMonth: '2026-03',
      amountCents: 29,
      description: 'IOF',
      createdAt: CREATED,
    });
    expect(dto).not.toHaveProperty('userId');
  });

  it('description null presente', () => {
    expect(InvoiceChargeMapper.toDto(charge({ description: null }))).toHaveProperty(
      'description',
      null,
    );
  });
});
