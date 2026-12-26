import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { IsMoneyCents } from '../../common/validators/is-money-cents.decorator';

export class CreateInvoiceChargeDto {
  @ApiProperty({ example: 3712, description: 'Valor do encargo em centavos (inteiro)' })
  @IsMoneyCents()
  amountCents!: number;

  /** Texto livre do usuário (juros, IOF, multa...). Nunca vai para log. */
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Juros do rotativo',
    maxLength: 255,
    description: 'null = omitido (sem descrição)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string | null;
}
