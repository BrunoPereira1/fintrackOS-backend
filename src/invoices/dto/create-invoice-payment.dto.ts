import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { IsMoneyCents } from '../../common/validators/is-money-cents.decorator';
import { IsIsoDate } from '../../common/validators/is-iso-date.decorator';

export class CreateInvoicePaymentDto {
  @ApiProperty({ example: 125090, description: 'Valor pago em centavos (inteiro)' })
  @IsMoneyCents()
  amountCents!: number;

  /** Data de calendário do pagamento; padrão hoje, nunca depois de hoje (D7). */
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-03-15',
    description: 'Data de calendário (YYYY-MM-DD), ≤ hoje. Padrão (omitido ou null): hoje',
  })
  @IsOptional()
  @IsIsoDate()
  paidOn?: string | null;
}
