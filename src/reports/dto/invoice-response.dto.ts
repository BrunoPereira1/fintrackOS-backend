import { ApiProperty } from '@nestjs/swagger';
import {
  LEDGER_INSTALLMENT_STATUSES,
  LEDGER_INVOICE_STATUSES,
  LedgerInstallmentStatus,
  LedgerInvoiceStatus,
} from '../../invoices/invoice-status';
import { ApiCentsProperty } from '../../common/decorators/api-cents-property.decorator';

// `enumName` vira $ref e descarta a description da propriedade no OpenAPI (sem plugin do
// Swagger, JSDoc também não chega lá): as regras vão na description da operação.
export const INVOICE_STATUS_RULE =
  'status da fatura: paid → open → closed → partially_paid → unpaid (paid = tem itens, todos ' +
  'cobertos; open = antes do fechamento; closed = até o vencimento; partially_paid = vencida com ' +
  'algo coberto; unpaid = vencida sem nada coberto).';
export const ITEM_STATUS_RULE =
  'status de parcela/encargo, derivado do razão: paid = totalmente coberto pelos pagamentos ' +
  '(FIFO); overdue = não totalmente coberto e vencimento da fatura antes de hoje; senão pending.';

export class InvoiceItemDto {
  @ApiProperty({ format: 'uuid' }) installmentId!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ example: 'Geladeira', nullable: true, type: String })
  description!: string | null;
  @ApiProperty({ nullable: true, type: String }) category!: string | null;
  @ApiProperty({ example: '2026-02-10', nullable: true, type: String, format: 'date' })
  purchaseDate!: string | null;
  @ApiProperty({ type: 'integer', example: 2 }) number!: number;
  @ApiProperty({ type: 'integer', example: 10, nullable: true })
  totalInstallments!: number | null;
  @ApiCentsProperty(12050, 'Valor da parcela em centavos') amountCents!: number;
  @ApiProperty({ example: '2026-03-05', format: 'date' }) dueDate!: string;
  @ApiProperty({ example: '2026-02-25', format: 'date' }) closingDate!: string;
  @ApiProperty({ enum: LEDGER_INSTALLMENT_STATUSES, enumName: 'LedgerInstallmentStatus' })
  status!: LedgerInstallmentStatus;
  @ApiCentsProperty(10000, 'Parte coberta pelos pagamentos, em centavos (D21)')
  coveredAmountCents!: number;
  @ApiCentsProperty(2050, 'Parte ainda não coberta, em centavos (D21)')
  remainingAmountCents!: number;
}

/** Encargo da fatura (juros/IOF/multa); `status` com a mesma regra das parcelas. */
export class InvoiceChargeItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiCentsProperty(3712, 'Valor do encargo em centavos') amountCents!: number;
  @ApiProperty({ example: 'Juros do rotativo', nullable: true, type: String })
  description!: string | null;
  @ApiProperty({ format: 'date-time', example: '2026-03-12T09:30:00.654Z' }) createdAt!: string;
  @ApiProperty({ enum: LEDGER_INSTALLMENT_STATUSES, enumName: 'LedgerInstallmentStatus' })
  status!: LedgerInstallmentStatus;
  @ApiCentsProperty(0, 'Parte coberta, em centavos') coveredAmountCents!: number;
  @ApiCentsProperty(3712, 'Parte não coberta, em centavos') remainingAmountCents!: number;
}

export class InvoicePaymentItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiCentsProperty(50000, 'Valor pago em centavos') amountCents!: number;
  @ApiProperty({
    example: '2026-03-18',
    nullable: true,
    type: String,
    format: 'date',
    description: 'null = pagamento legado migrado (D18)',
  })
  paidOn!: string | null;
  @ApiProperty({
    nullable: true,
    type: Boolean,
    description: 'paidOn depois do vencimento desta fatura (informativo); null no legado',
  })
  paidLate!: boolean | null;
}

/** Fatura do mês pelo razão do cartão; dinheiro em centavos inteiros (C3). */
export class InvoiceResponseDto {
  @ApiProperty({ format: 'uuid' }) cardId!: string;
  @ApiProperty() cardName!: string;
  @ApiProperty({ example: '2026-03', description: 'Mês do vencimento' }) month!: string;
  @ApiProperty({ example: '2026-02-25', format: 'date' }) closingDate!: string;
  @ApiProperty({ example: '2026-03-05', format: 'date' }) dueDate!: string;
  @ApiProperty({ enum: LEDGER_INVOICE_STATUSES, enumName: 'LedgerInvoiceStatus' })
  status!: LedgerInvoiceStatus;
  @ApiCentsProperty(
    0,
    'Σ não coberto das faturas anteriores; só depois do vencimento da anterior (D10)',
  )
  previousBalanceCents!: number;
  @ApiCentsProperty(125090, 'Σ parcelas do mês') installmentsTotalCents!: number;
  @ApiCentsProperty(3712, 'Σ encargos do mês') chargesTotalCents!: number;
  @ApiCentsProperty(50000, 'Σ pagamentos lançados nesta fatura') paymentsTotalCents!: number;
  @ApiCentsProperty(50000, 'Σ coberto dos itens do mês') coveredAmountCents!: number;
  @ApiCentsProperty(78802, 'Σ não coberto dos itens do mês') remainingCents!: number;
  @ApiCentsProperty(78802, 'previousBalanceCents + remainingCents') amountDueCents!: number;
  @ApiProperty({ type: [InvoiceItemDto], description: 'Parcelas na ordem de alocação (FIFO)' })
  items!: InvoiceItemDto[];
  @ApiProperty({ type: [InvoiceChargeItemDto] }) charges!: InvoiceChargeItemDto[];
  @ApiProperty({ type: [InvoicePaymentItemDto] }) payments!: InvoicePaymentItemDto[];
}
