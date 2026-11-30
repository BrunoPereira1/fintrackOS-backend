import { ApiProperty } from '@nestjs/swagger';

/** Dinheiro de resposta em centavos inteiros (C3): `type: 'integer'` no OpenAPI. */
export const ApiCentsProperty = (example: number, description?: string): PropertyDecorator =>
  ApiProperty({ type: 'integer', example, ...(description ? { description } : {}) });
