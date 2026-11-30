import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * 503 que o `AuthGuard` pode devolver em **toda** rota autenticada (Firebase fora ao validar o
 * token). Declarado na classe de cada controller, ao lado do 401 (api-contract.md §8).
 */
export const AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION =
  'AUTH_PROVIDER_UNAVAILABLE — provedor de autenticação indisponível; tente de novo';

export class ValidationErrorItemDto {
  @ApiProperty({ example: 'totalAmountCents' }) field!: string;
  @ApiProperty({ example: 'isInt' }) constraint!: string;
  @ApiProperty({ example: 'totalAmountCents must be an integer number' }) message!: string;
}

/**
 * Corpo de erro da API (C2/C16). O cliente decide pelo `code` (estável, `UPPER_SNAKE`);
 * `message` é texto em inglês para debug — string, ou array no erro de validação.
 */
export class ApiErrorResponseDto {
  @ApiProperty({ type: 'integer', example: 404 }) statusCode!: number;

  @ApiProperty({
    example: 'CARD_NOT_FOUND',
    description:
      'Code estável: derivado de ErrorMessages, VALIDATION_FAILED, PLAN_REQUIRED ou o code do status',
  })
  code!: string;

  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    example: 'Card not found',
  })
  message!: string | string[];

  @ApiProperty({ example: 'Not Found' }) error!: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { requiredPlan: 'premium' },
    description: 'Dados do erro (ex.: PLAN_REQUIRED → { requiredPlan }). Chaves novas são aditivas',
  })
  details?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: [ValidationErrorItemDto],
    description: 'Só em VALIDATION_FAILED: um item por constraint violada',
  })
  errors?: ValidationErrorItemDto[];
}
