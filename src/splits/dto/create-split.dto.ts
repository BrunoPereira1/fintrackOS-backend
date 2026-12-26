import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { IsMoneyCents } from '../../common/validators/is-money-cents.decorator';

export class CreateSplitDto {
  @ApiProperty({
    format: 'uuid',
    example: '0b6c1a52-3a9e-4c55-8f0e-2f1f5a3e9c11',
    description: 'Contato do próprio usuário que deve esta parte',
  })
  @IsUUID()
  contactId!: string;

  @ApiProperty({
    type: 'integer',
    example: 7550,
    description: 'Valor devido em centavos (inteiro)',
  })
  @IsMoneyCents()
  assignedAmountCents!: number;

  @ApiProperty({ format: 'uuid', example: '6f1c1d2e-8b8a-4c1e-9b1a-1a2b3c4d5e6f' })
  @IsUUID()
  transactionId!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    format: 'uuid',
    example: '3d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d',
    description: 'Item da mesma transação (opcional; null = omitido)',
  })
  @IsOptional()
  @IsUUID()
  itemId?: string | null;
}
