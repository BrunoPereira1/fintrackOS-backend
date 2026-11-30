import { ApiProperty } from '@nestjs/swagger';
import { SplitStatus } from '../entities/cost-split.entity';

export class SplitContactDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
}

export class SplitResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) contactId!: string;

  @ApiProperty({ type: SplitContactDto, description: 'Contato resumido (sem telefone)' })
  contact!: SplitContactDto;

  @ApiProperty({ type: 'integer', example: 5000, description: 'Valor devido em centavos' })
  assignedAmountCents!: number;

  @ApiProperty({ enum: SplitStatus, enumName: 'SplitStatus' }) status!: SplitStatus;

  @ApiProperty({ type: Date, nullable: true, description: 'Quando foi pago; null = pendente' })
  paidAt!: Date | null;

  @ApiProperty({ format: 'uuid' }) transactionId!: string;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Item da transação; null = split do total',
  })
  itemId!: string | null;
}
