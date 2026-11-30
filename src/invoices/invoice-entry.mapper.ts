import { toCents } from '../common/money';
import { InvoicePayment } from './entities/invoice-payment.entity';
import { InvoiceCharge } from './entities/invoice-charge.entity';
import {
  InvoiceChargeResponseDto,
  InvoicePaymentResponseDto,
} from './dto/invoice-entry-response.dto';

// Dinheiro em centavos e sem `userId` na resposta (C3/C5); decimal chega do Postgres como string

export class InvoicePaymentMapper {
  static toDto(p: InvoicePayment): InvoicePaymentResponseDto {
    return {
      id: p.id,
      cardId: p.cardId,
      invoiceMonth: p.invoiceMonth,
      amountCents: toCents(p.amount),
      paidOn: p.paidOn ?? null,
      createdAt: p.createdAt,
    };
  }
}

export class InvoiceChargeMapper {
  static toDto(c: InvoiceCharge): InvoiceChargeResponseDto {
    return {
      id: c.id,
      cardId: c.cardId,
      invoiceMonth: c.invoiceMonth,
      amountCents: toCents(c.amount),
      description: c.description ?? null,
      createdAt: c.createdAt,
    };
  }
}
