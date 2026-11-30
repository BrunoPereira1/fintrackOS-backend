import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class LivenessResponseDto {
  @ApiProperty({ example: 'ok' }) status!: string;
}

/** Corpo do `HealthCheckService` (terminus) no 200. */
export class HealthResponseDto {
  @ApiProperty({
    enum: ['ok'],
    example: 'ok',
    description: 'Sempre ok no 200; falha de dependência responde 503',
  })
  status!: 'ok';

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { database: { status: 'up' }, redis: { status: 'up' } },
    description: 'Dependências saudáveis',
  })
  info?: Record<string, { status: string }>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: {},
    description: 'Dependências com falha (vazio quando status = ok)',
  })
  error?: Record<string, { status: string }>;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { database: { status: 'up' }, redis: { status: 'up' } },
    description: 'Estado de cada dependência',
  })
  details!: Record<string, { status: string }>;
}
