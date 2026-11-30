import { BadRequestException, HttpStatus } from '@nestjs/common';
import { ValidationError } from 'class-validator';
import { ValidationErrorItemDto } from './api-error-response.dto';
import { VALIDATION_FAILED_CODE } from './error-codes';

function flatten(errors: ValidationError[], parentPath = ''): ValidationErrorItemDto[] {
  return errors.flatMap((error) => {
    const field = parentPath ? `${parentPath}.${error.property}` : error.property;
    // Mesmo texto do ValidationPipe do Nest (prependConstraintsWithParentProp): aninhado leva o
    // caminho do pai na frente (`items.0.name must be ...`), e dois itens não colapsam.
    const own = Object.entries(error.constraints ?? {}).map(([constraint, message]) => ({
      field,
      constraint,
      message: parentPath ? `${parentPath}.${message}` : message,
    }));
    return [...own, ...flatten(error.children ?? [], field)];
  });
}

/**
 * `exceptionFactory` do `ValidationPipe` global (C2): 400 `VALIDATION_FAILED`, `message` continua
 * array de strings (texto idêntico ao padrão do Nest, com o caminho do pai em aninhados) e
 * `errors` traz `{ field, constraint, message }` (`field` com o caminho completo `a.0.b`).
 */
export function validationExceptionFactory(errors: ValidationError[]): BadRequestException {
  const items = flatten(errors);
  return new BadRequestException({
    statusCode: HttpStatus.BAD_REQUEST,
    code: VALIDATION_FAILED_CODE,
    message: items.map((item) => item.message),
    error: 'Bad Request',
    errors: items,
  });
}
