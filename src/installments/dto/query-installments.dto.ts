import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { IsIsoDate } from '../../common/validators/is-iso-date.decorator';
import {
  LEDGER_INSTALLMENT_STATUSES,
  LedgerInstallmentStatus,
} from '../../invoices/invoice-status';

export class QueryInstallmentsDto extends PaginationDto {
  @ApiPropertyOptional({
    enum: LEDGER_INSTALLMENT_STATUSES,
    enumName: 'LedgerInstallmentStatus',
    description: 'Filtra pelo status derivado (cartão: razão da fatura; órfã: gravado)',
  })
  @IsOptional()
  @IsIn(LEDGER_INSTALLMENT_STATUSES)
  status?: LedgerInstallmentStatus;

  @ApiPropertyOptional({ example: '2026-03-01', description: 'Vencimento inicial (YYYY-MM-DD)' })
  @IsOptional()
  @IsIsoDate()
  dateFrom?: string;

  @ApiPropertyOptional({ example: '2026-03-31', description: 'Vencimento final (YYYY-MM-DD)' })
  @IsOptional()
  @IsIsoDate()
  dateTo?: string;

  @ApiPropertyOptional({ format: 'uuid', example: '3f1c2a9e-8b7d-4c6e-9a1b-2d3e4f5a6b7c' })
  @IsOptional()
  @IsUUID()
  cardId?: string;
}
