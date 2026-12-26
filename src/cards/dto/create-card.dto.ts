import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsInt, IsString, Max, Min, MaxLength, MinLength } from 'class-validator';
import { CardBrand } from '../entities/credit-card.entity';
import { IsMoneyCents } from '../../common/validators/is-money-cents.decorator';

export class CreateCardDto {
  @ApiProperty({ example: 'Nubank Platinum', minLength: 1, maxLength: 255 })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name!: string;

  @ApiProperty({ enum: CardBrand, enumName: 'CardBrand' })
  @IsEnum(CardBrand)
  brand!: CardBrand;

  @ApiProperty({ type: 'integer', example: 10, minimum: 1, maximum: 28 })
  @IsInt()
  @Min(1)
  @Max(28)
  closingDay!: number;

  @ApiProperty({ type: 'integer', example: 17, minimum: 1, maximum: 28 })
  @IsInt()
  @Min(1)
  @Max(28)
  dueDay!: number;

  @ApiProperty({
    example: 500000,
    description: 'Limite de crédito em centavos (inteiro); 0 = sem limite informado',
  })
  @IsMoneyCents({ min: 0 })
  creditLimitCents!: number;
}
