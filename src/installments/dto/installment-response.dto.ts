import { ApiProperty } from '@nestjs/swagger';
import {
  LEDGER_INSTALLMENT_STATUSES,
  LedgerInstallmentStatus,
} from '../../invoices/invoice-status';

/**
 * Regra do `status` derivado da parcela. `enumName` vira `$ref` e descarta a description da
 * propriedade no OpenAPI: o texto também vai na description das operações que devolvem parcelas.
 */
export const LEDGER_INSTALLMENT_STATUS_RULE =
  'Derivado: parcela de cartão pelo razão da fatura (paid = totalmente coberta; overdue = ' +
  'não coberta e fatura vencida); órfã legada pelo status gravado (pending vencida → overdue)';

/** Parcela (`GET/PATCH /installments`): dinheiro em centavos inteiros (C3), sem `userId`. */
export class InstallmentResponseDto {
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
    description: 'Fechamento da fatura da parcela',
  })
  closingDate!: string;

  @ApiProperty({ format: 'uuid' }) transactionId!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'null = parcela órfã legada (cartão removido antes do arquivamento)',
  })
  cardId!: string | null;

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
