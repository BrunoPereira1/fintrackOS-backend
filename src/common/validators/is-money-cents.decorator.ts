import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { MAX_MONEY_CENTS } from '../money-limits';

/**
 * Dinheiro de entrada da API: inteiro em centavos (`12.5` é rejeitado), de `min` (padrão 1) até
 * `MAX_MONEY_CENTS`. Use `{ min: 0 }` onde zero é legítimo.
 *
 * Coloque o seu `@ApiProperty`/`@ApiPropertyOptional` ACIMA deste decorator; ele define
 * description/example padrão.
 */
export function IsMoneyCents(options: { min?: number } = {}): PropertyDecorator {
  const min = options.min ?? 1;
  return applyDecorators(
    ApiProperty({
      type: 'integer',
      minimum: min,
      maximum: MAX_MONEY_CENTS,
      example: 1250,
      description: 'Valor em centavos (inteiro)',
    }),
    IsInt(),
    Min(min),
    Max(MAX_MONEY_CENTS),
  );
}
