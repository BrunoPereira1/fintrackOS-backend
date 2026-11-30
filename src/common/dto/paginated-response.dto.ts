import { ApiProperty } from '@nestjs/swagger';

/** Forma interna de uma página (service → controller). */
export interface Paginated<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

/** Envelope Swagger de listas paginadas; `data` é tipado por `ApiPaginatedResponse(Model)`. */
export class PaginatedResponseDto<T> implements Paginated<T> {
  data!: T[];

  @ApiProperty({ type: 'integer', example: 42 })
  total!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  page!: number;

  @ApiProperty({ type: 'integer', example: 20 })
  limit!: number;
}
