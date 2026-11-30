import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, Matches } from 'class-validator';

/** Data sem fuso `YYYY-MM-DD` estrita (rejeita horário e datas inexistentes como 2026-02-30).
 *
 * Coloque o seu `@ApiProperty`/`@ApiPropertyOptional` ACIMA deste decorator; ele define
 * description/example padrão.
 */
export function IsIsoDate(): PropertyDecorator {
  return applyDecorators(
    ApiProperty({ type: 'string', format: 'date', example: '2026-11-29' }),
    Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '$property must be in YYYY-MM-DD format' }),
    IsDateString({ strict: true }),
  );
}
