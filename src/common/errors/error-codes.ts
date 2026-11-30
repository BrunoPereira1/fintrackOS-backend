import { ForbiddenException, HttpStatus } from '@nestjs/common';
import type { Plan } from '../../users/enums/plan.enum';
import { ErrorMessages } from '../constants/error-messages';

/** Code de `ErrorMessages.PLAN_REQUIRED` (função): vai sempre com `details.requiredPlan` (C16). */
export const PLAN_REQUIRED_CODE = 'PLAN_REQUIRED';
export const VALIDATION_FAILED_CODE = 'VALIDATION_FAILED';
export const INTERNAL_ERROR_CODE = 'INTERNAL_ERROR';

/**
 * Mapa reverso texto → code (C2), derivado das chaves de `ErrorMessages` sem mudar os textos:
 * chave simples → ela mesma (`CONCURRENT_UPDATE`); aninhada `NOT_FOUND.X` → `X_NOT_FOUND`.
 * Valores função (`PLAN_REQUIRED`) ficam fora: o code vem no corpo da exceção.
 */
const CODE_BY_MESSAGE: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [key, value] of Object.entries(ErrorMessages)) {
    if (typeof value === 'string') {
      map.set(value, key);
    } else if (value && typeof value === 'object') {
      for (const [subKey, text] of Object.entries(value as Record<string, unknown>)) {
        if (typeof text === 'string') map.set(text, `${subKey}_${key}`);
      }
    }
  }
  return map;
})();

export function errorCodeForMessage(message: string): string | undefined {
  return CODE_BY_MESSAGE.get(message);
}

/** Pares `[message, code]` de todas as mensagens string (usado nos testes de unicidade). */
export function errorCodeEntries(): [string, string][] {
  return [...CODE_BY_MESSAGE.entries()];
}

const CODE_BY_STATUS: Readonly<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'BAD_REQUEST',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.METHOD_NOT_ALLOWED]: 'METHOD_NOT_ALLOWED',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'UNSUPPORTED_MEDIA_TYPE',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'UNPROCESSABLE_ENTITY',
  [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'SERVICE_UNAVAILABLE',
};

/**
 * Code para exceções sem code próprio (guard, throttler, pipes do Nest). 4xx sem mapeamento →
 * `BAD_REQUEST` (erro do cliente nunca vira `INTERNAL_ERROR`); 5xx/outros → `INTERNAL_ERROR`.
 */
export function defaultCodeForStatus(status: number): string {
  const mapped = CODE_BY_STATUS[status];
  if (mapped) return mapped;
  return status >= 400 && status < 500 ? 'BAD_REQUEST' : INTERNAL_ERROR_CODE;
}

const CODE_FORMAT = /^[A-Z][A-Z0-9_]*$/;

/** `code` vindo do corpo de uma exceção só vale se estiver em `UPPER_SNAKE`. */
export function isValidErrorCode(code: unknown): code is string {
  return typeof code === 'string' && CODE_FORMAT.test(code);
}

/** 403 de plano insuficiente com o plano exigido em `details` (C16). */
export function planRequiredException(plan: Plan): ForbiddenException {
  return new ForbiddenException({
    statusCode: HttpStatus.FORBIDDEN,
    code: PLAN_REQUIRED_CODE,
    message: ErrorMessages.PLAN_REQUIRED(plan),
    error: 'Forbidden',
    details: { requiredPlan: plan },
  });
}
