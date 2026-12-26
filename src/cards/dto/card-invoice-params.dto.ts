import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, Matches } from 'class-validator';
import { MONTH_MESSAGE, MONTH_REGEX } from '../../common/validators/month';

export class CardInvoiceParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  cardId!: string;

  @ApiProperty({
    example: '2026-03',
    description: 'Mês da fatura (vencimento), YYYY-MM',
    pattern: MONTH_REGEX.source,
  })
  @Matches(MONTH_REGEX, { message: MONTH_MESSAGE })
  month!: string;
}

export class CardInvoiceEntryParamsDto extends CardInvoiceParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}
