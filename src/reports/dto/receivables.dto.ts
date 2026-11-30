import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { ReceivablesStatusFilter } from '../receivables.calculator';
import { SplitStatus } from '../../splits/split-status.enum';
import { ApiCentsProperty } from '../../common/decorators/api-cents-property.decorator';

const STATUS_FILTERS: ReceivablesStatusFilter[] = ['pending', 'paid', 'all'];

export class ReceivablesQueryDto {
  @ApiPropertyOptional({
    enum: STATUS_FILTERS,
    enumName: 'ReceivablesStatusFilter',
    default: 'pending',
  })
  @IsOptional()
  @IsIn(STATUS_FILTERS)
  status: ReceivablesStatusFilter = 'pending';

  @ApiPropertyOptional({ format: 'uuid', description: 'Restringe a um contato' })
  @IsOptional()
  @IsUUID()
  contactId?: string;
}

/** Progresso pelo status derivado do razão (paga = totalmente coberta); órfã: gravado (D18). */
export class InstallmentProgressDto {
  @ApiProperty({ type: 'integer', example: 6 }) total!: number;
  @ApiProperty({ type: 'integer', example: 2, description: 'Parcelas totalmente cobertas' })
  paid!: number;
  @ApiProperty({ type: 'integer', example: 4, description: 'Parcelas não totalmente cobertas' })
  remaining!: number;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date',
    example: '2026-04-05',
    description: 'Menor vencimento entre as não totalmente cobertas',
  })
  nextDueDate!: string | null;
}

export class ReceivableSplitDto {
  @ApiProperty({ format: 'uuid' }) splitId!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ example: '2026-03-01', format: 'date' }) transactionDate!: string;
  @ApiCentsProperty(60000, 'Valor cheio do split em centavos') amountCents!: number;
  @ApiProperty({ enum: SplitStatus, enumName: 'SplitStatus' }) status!: SplitStatus;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: '2026-03-10T12:00:00.000Z',
  })
  paidAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: InstallmentProgressDto,
    description: 'Situação das parcelas da compra no cartão; null para pix/dinheiro',
  })
  installments!: InstallmentProgressDto | null;
}

export class ReceivableContactDto {
  @ApiProperty({ format: 'uuid' }) contactId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) email!: string | null;
  @ApiCentsProperty(15050, 'Σ splits pendentes (histórico), em centavos') pendingCents!: number;
  @ApiCentsProperty(4000, 'Σ splits pagos (histórico), em centavos') paidCents!: number;
  @ApiProperty({ type: 'integer', example: 3 }) pendingCount!: number;
  @ApiProperty({ nullable: true, type: String, format: 'date', example: '2026-01-15' })
  oldestPendingDate!: string | null;
  @ApiProperty({ type: [ReceivableSplitDto], description: 'Splits conforme o filtro de status' })
  splits!: ReceivableSplitDto[];
}

export class ReceivablesTotalsDto {
  @ApiCentsProperty(15050, 'Σ pendente dos contatos listados') pendingCents!: number;
  @ApiCentsProperty(4000, 'Σ pago dos contatos listados') paidCents!: number;
}

export class ReceivablesResponseDto {
  @ApiProperty({ type: ReceivablesTotalsDto }) totals!: ReceivablesTotalsDto;
  @ApiProperty({ type: [ReceivableContactDto] }) contacts!: ReceivableContactDto[];
}
