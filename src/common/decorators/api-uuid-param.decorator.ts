import { ApiParam } from '@nestjs/swagger';

/**
 * Documenta um path param validado por `ParseUUIDPipe` (`format: uuid` no OpenAPI). Mantenha o
 * `ParseUUIDPipe` no `@Param`: o pipe é o que valida e define o `code` do erro.
 */
export const ApiUuidParam = (name = 'id'): MethodDecorator =>
  ApiParam({ name, type: 'string', format: 'uuid' });
