import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';

/** `transactionId` continua obrigatório; a lista (dos splits dessa transação) é paginada (C7). */
export class QuerySplitsDto extends PaginationDto {
  @ApiProperty({
    format: 'uuid',
    example: '2b0d1c1e-8f1a-4c39-9d6e-0e0f7c2a9b11',
    description: 'Transação cujos splits serão listados',
  })
  @IsUUID()
  transactionId!: string;
}
