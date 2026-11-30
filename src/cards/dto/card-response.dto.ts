import { ApiProperty } from '@nestjs/swagger';
import { CardBrand } from '../entities/credit-card.entity';

export class CardResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'Nubank Platinum' }) name!: string;
  @ApiProperty({ enum: CardBrand, enumName: 'CardBrand' }) brand!: CardBrand;
  @ApiProperty({ type: 'integer', example: 10, minimum: 1, maximum: 28 }) closingDay!: number;
  @ApiProperty({ type: 'integer', example: 17, minimum: 1, maximum: 28 }) dueDay!: number;

  @ApiProperty({
    type: 'integer',
    example: 500000,
    description: 'Limite de crédito em centavos; 0 = sem limite informado',
  })
  creditLimitCents!: number;

  @ApiProperty({
    nullable: true,
    type: Date,
    description: 'Data de arquivamento (D12); null = ativo',
  })
  archivedAt!: Date | null;

  @ApiProperty({
    type: 'integer',
    example: 125090,
    description: 'Dívida em aberto em centavos (Σ itens não cobertos do razão, D11)',
  })
  outstandingCents!: number;

  @ApiProperty({
    type: 'integer',
    example: 0,
    description: 'Crédito (pago a maior) em centavos, separado do limite (D11)',
  })
  creditCents!: number;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 374910,
    description:
      'creditLimitCents − outstandingCents (nunca acima do limite, pode ser negativo); null quando creditLimitCents = 0 (D11)',
  })
  availableLimitCents!: number | null;

  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}
