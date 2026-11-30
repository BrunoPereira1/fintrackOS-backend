import { ApiProperty } from '@nestjs/swagger';
import { AssetType, AssetStatus } from '../entities/asset.entity';

export class AssetResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'PETR4' }) name!: string;
  @ApiProperty({ enum: AssetType, enumName: 'AssetType' }) type!: AssetType;

  @ApiProperty({
    enum: AssetStatus,
    enumName: 'AssetStatus',
    description: 'sold = removido pelo DELETE (soft delete)',
  })
  status!: AssetStatus;

  @ApiProperty({
    type: 'number',
    example: 0.000123,
    description:
      'Preço médio em reais, até 6 casas (exceção única à regra de centavos — C15); number, nunca string',
  })
  averagePrice!: number;

  @ApiProperty({ type: 'number', example: 100, description: 'Quantidade, até 6 casas' })
  currentQuantity!: number;

  @ApiProperty({ type: 'string', format: 'date', example: '2026-01-15' })
  acquisitionDate!: string;

  @ApiProperty({ type: Date }) createdAt!: Date;
  @ApiProperty({ type: Date }) updatedAt!: Date;
}
