import { ApiProperty } from '@nestjs/swagger';

export class InvoicePaymentResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) cardId!: string;
  @ApiProperty({ example: '2026-03', description: 'Mês da fatura (vencimento), YYYY-MM' })
  invoiceMonth!: string;
  @ApiProperty({ type: 'integer', example: 125090, description: 'Valor pago em centavos' })
  amountCents!: number;
  @ApiProperty({
    nullable: true,
    type: 'string',
    format: 'date',
    example: '2026-03-15',
    description: 'Data de calendário do pagamento (YYYY-MM-DD)',
  })
  paidOn!: string | null;
  @ApiProperty() createdAt!: Date;
}

export class InvoiceChargeResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) cardId!: string;
  @ApiProperty({ example: '2026-03', description: 'Mês da fatura (vencimento), YYYY-MM' })
  invoiceMonth!: string;
  @ApiProperty({ type: 'integer', example: 3712, description: 'Valor do encargo em centavos' })
  amountCents!: number;
  @ApiProperty({ example: 'Juros do rotativo', nullable: true, type: String })
  description!: string | null;
  @ApiProperty() createdAt!: Date;
}
