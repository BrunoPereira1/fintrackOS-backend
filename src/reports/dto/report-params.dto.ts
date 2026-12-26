import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, Matches } from 'class-validator';
import { MONTH_MESSAGE, MONTH_REGEX } from '../../common/validators/month';

export class MonthParamDto {
  @ApiProperty({
    example: '2026-03',
    description: 'Mês no formato YYYY-MM',
    pattern: MONTH_REGEX.source,
  })
  @Matches(MONTH_REGEX, { message: MONTH_MESSAGE })
  month!: string;
}

export class InvoiceParamsDto extends MonthParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  cardId!: string;
}
