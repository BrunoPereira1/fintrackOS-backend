import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { TransactionType } from '../entities/transaction.entity';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { IsIsoDate } from '../../common/validators/is-iso-date.decorator';

export class QueryTransactionsDto extends PaginationDto {
  @ApiPropertyOptional({ enum: TransactionType, enumName: 'TransactionType' })
  @IsOptional()
  @IsEnum(TransactionType)
  type?: TransactionType;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  category?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cardId?: string;

  @ApiPropertyOptional({ description: 'Data inicial inclusiva (YYYY-MM-DD)' })
  @IsOptional()
  @IsIsoDate()
  dateFrom?: string;

  @ApiPropertyOptional({ description: 'Data final inclusiva (YYYY-MM-DD)' })
  @IsOptional()
  @IsIsoDate()
  dateTo?: string;
}
