import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNumber, IsString, Max, Min, MaxLength, MinLength } from 'class-validator';
import { AssetType } from '../entities/asset.entity';
import { MAX_ASSET_DECIMAL } from '../../common/money-limits';
import { IsIsoDate } from '../../common/validators/is-iso-date.decorator';

export class CreateAssetDto {
  @ApiProperty({ example: 'PETR4' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name!: string;

  @ApiProperty({ enum: AssetType, enumName: 'AssetType' })
  @IsEnum(AssetType)
  type!: AssetType;

  @ApiProperty({
    type: 'number',
    example: 37.42,
    minimum: 0,
    maximum: MAX_ASSET_DECIMAL,
    description: 'Preço médio em reais, até 6 casas (exceção única à regra de centavos — C15)',
  })
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  @Max(MAX_ASSET_DECIMAL)
  averagePrice!: number;

  @ApiProperty({
    type: 'number',
    example: 100,
    minimum: 0,
    maximum: MAX_ASSET_DECIMAL,
    description: 'Quantidade, até 6 casas',
  })
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  @Max(MAX_ASSET_DECIMAL)
  currentQuantity!: number;

  @ApiProperty({ example: '2026-01-15', description: 'Data de aquisição (YYYY-MM-DD)' })
  @IsIsoDate()
  acquisitionDate!: string;
}
