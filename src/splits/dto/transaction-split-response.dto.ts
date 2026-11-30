import { ApiProperty } from '@nestjs/swagger';
import { SplitStatus } from '../entities/cost-split.entity';
import { SplitContactDto } from './split-response.dto';

/** Split embutido no detalhe da transação (`GET /transactions/:id`): dinheiro em centavos. */
export class TransactionSplitResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) contactId!: string;

  @ApiProperty({ type: SplitContactDto, description: 'Contato resumido (sem telefone)' })
  contact!: SplitContactDto;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Item da transação; null = split do total',
  })
  itemId!: string | null;

  @ApiProperty({ type: 'integer', example: 5000, description: 'Valor devido em centavos' })
  assignedAmountCents!: number;

  @ApiProperty({ enum: SplitStatus, enumName: 'SplitStatus' }) status!: SplitStatus;

  @ApiProperty({ type: Date, nullable: true, description: 'Quando foi pago; null = pendente' })
  paidAt!: Date | null;
}
