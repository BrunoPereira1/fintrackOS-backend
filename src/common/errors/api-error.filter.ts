import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { STATUS_CODES } from 'http';
import { errorTag } from '../error-tag';
import { ApiErrorResponseDto } from './api-error-response.dto';
import {
  defaultCodeForStatus,
  errorCodeForMessage,
  INTERNAL_ERROR_CODE,
  isValidErrorCode,
} from './error-codes';

const GENERIC_INTERNAL_MESSAGE = 'Internal server error';

type ExceptionBody = Partial<Record<keyof ApiErrorResponseDto, unknown>>;

/** Erro de middleware no padrão `http-errors` (ex.: body-parser com JSON malformado). */
interface ClientHttpError {
  status: number;
  message: string;
  expose: true;
}

function isClientHttpError(exception: unknown): exception is ClientHttpError {
  const err = exception as Partial<ClientHttpError> | null;
  return (
    !!err &&
    err.expose === true &&
    typeof err.status === 'number' &&
    err.status >= 400 &&
    err.status < 500 &&
    typeof err.message === 'string'
  );
}

const statusText = (status: number): string => STATUS_CODES[status] ?? 'Error';

/**
 * Só as linhas `at ...` da stack: a 1ª linha (`Name: message`, que pode ter várias linhas) traz a
 * mensagem interna e fica de fora.
 */
function stackFrames(exception: unknown): string | undefined {
  const stack = exception instanceof Error ? exception.stack : undefined;
  if (!stack) return undefined;
  const frames = stack.split('\n').filter((line) => /^\s+at /.test(line));
  return frames.length ? frames.join('\n') : undefined;
}

/**
 * Formato único do corpo de erro (C2/C16): `{ statusCode, code, message, error, details?, errors? }`.
 *  - `HttpException`: `code` do corpo, senão derivado do texto (`ErrorMessages`), senão do status;
 *  - erro não-HTTP: 500 `INTERNAL_ERROR` com mensagem genérica (nunca a interna), e loga o erro.
 * Estende `BaseExceptionFilter` só para delegar contextos que não são HTTP.
 * Registrado em `configureApp` **antes** do `DeletedUserFilter` (o último registrado é consultado primeiro).
 */
@Catch()
export class ApiErrorFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('ExceptionsHandler');

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') return super.catch(exception, host);

    const adapter = this.httpAdapterHost?.httpAdapter ?? this.applicationRef;
    if (!adapter) return super.catch(exception, host);

    const res: unknown = host.switchToHttp().getResponse();
    // Igual ao BaseExceptionFilter: resposta já começou (stream) → só encerra
    if (adapter.isHeadersSent(res)) {
      adapter.end(res);
      return;
    }
    const body = this.toBody(exception);
    adapter.reply(res, body, body.statusCode);
  }

  private toBody(exception: unknown): ApiErrorResponseDto {
    if (exception instanceof HttpException) return this.fromHttpException(exception);

    if (isClientHttpError(exception)) {
      return {
        statusCode: exception.status,
        code: defaultCodeForStatus(exception.status),
        message: exception.message,
        error: statusText(exception.status),
      };
    }

    // Log sem PII (patterns.md): só o tag (`code`/`name`) e os frames da stack — nunca
    // `err.message`, que em erro de SDK/Postgres pode ecoar e-mail, documento ou valores da query.
    this.logger.error(errorTag(exception), stackFrames(exception));
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: INTERNAL_ERROR_CODE,
      message: GENERIC_INTERNAL_MESSAGE,
      error: statusText(HttpStatus.INTERNAL_SERVER_ERROR),
    };
  }

  private fromHttpException(exception: HttpException): ApiErrorResponseDto {
    const statusCode = exception.getStatus();
    const response = exception.getResponse();
    const raw: ExceptionBody = typeof response === 'object' && response !== null ? response : {};

    const message =
      typeof raw.message === 'string' || Array.isArray(raw.message)
        ? (raw.message as string | string[])
        : typeof response === 'string'
          ? response
          : exception.message;
    const code =
      (isValidErrorCode(raw.code) ? raw.code : undefined) ??
      (typeof message === 'string' ? errorCodeForMessage(message) : undefined) ??
      defaultCodeForStatus(statusCode);

    const body: ApiErrorResponseDto = {
      statusCode,
      code,
      message,
      error: typeof raw.error === 'string' ? raw.error : statusText(statusCode),
    };
    if (raw.details && typeof raw.details === 'object') {
      body.details = raw.details as Record<string, unknown>;
    }
    if (Array.isArray(raw.errors)) body.errors = raw.errors as ApiErrorResponseDto['errors'];
    return body;
  }
}
