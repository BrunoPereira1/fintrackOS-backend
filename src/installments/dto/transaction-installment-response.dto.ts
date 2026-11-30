import { ApiProperty } from '@nestjs/swagger';
import {
  LEDGER_INSTALLMENT_STATUSES,
  LedgerInstallmentStatus,
} from '../../invoices/invoice-status';
import { LEDGER_INSTALLMENT_STATUS_RULE } from './installment-response.dto';

/**
 * Parcela embutida no detalhe da transação (`GET /transactions/:id` e resposta de `POST`/`PATCH`):
 * dinheiro em centavos.
 */
export class TransactionInstallmentResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: 'integer', example: 2 }) number!: number;
  @ApiProperty({ type: 'integer', example: 10 }) totalInstallments!: number;

  @ApiProperty({ type: 'integer', example: 12050, description: 'Valor da parcela em centavos' })
  amountCents!: number;

  @ApiProperty({ type: 'string', format: 'date', example: '2026-03-17' })
  dueDate!: string;

  @ApiProperty({
    type: 'string',
    format: 'date',
    example: '2026-03-10',
    description: 'Fechamento da fatura da parcela (D14)',
  })
  closingDate!: string;

  @ApiProperty({
    enum: LEDGER_INSTALLMENT_STATUSES,
    enumName: 'LedgerInstallmentStatus',
    description: LEDGER_INSTALLMENT_STATUS_RULE,
  })
  status!: LedgerInstallmentStatus;

  @ApiProperty({
    type: 'integer',
    example: 10000,
    description: 'Parte coberta pelos pagamentos de fatura, em centavos',
  })
  coveredAmountCents!: number;

  @ApiProperty({
    type: 'integer',
    example: 2050,
    description: 'Parte ainda não coberta, em centavos',
  })
  remainingAmountCents!: number;
}
