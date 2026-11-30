import { ArgumentsHost, Catch, UnauthorizedException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { ErrorMessages } from '../constants/error-messages';
import { isForeignKeyViolation } from '../db-errors';
import { ApiErrorFilter } from '../errors/api-error.filter';

/** FKs que apontam para `users` seguem a convenção `FK_<tabela>_user`. */
const USER_FK_PATTERN = /^FK_[a-z_]+_user$/;

/**
 * Sessão residual de conta excluída (D39): o token Firebase ainda é válido, mas o usuário
 * foi removido; um INSERT que referencia `users` falha com FK 23503. Vira 401 `INVALID_TOKEN`,
 * não 500. Qualquer outro erro de banco segue para o filtro de formato (500 `INTERNAL_ERROR`).
 * Estende `ApiErrorFilter` para que a resposta siga o corpo do contrato (C2).
 */
@Catch(QueryFailedError)
export class DeletedUserFilter extends ApiErrorFilter {
  catch(exception: QueryFailedError, host: ArgumentsHost): void {
    const constraint = (exception.driverError as { constraint?: string } | undefined)?.constraint;
    if (isForeignKeyViolation(exception) && constraint && USER_FK_PATTERN.test(constraint)) {
      return super.catch(new UnauthorizedException(ErrorMessages.INVALID_TOKEN), host);
    }
    return super.catch(exception, host);
  }
}
