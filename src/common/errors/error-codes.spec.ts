import { ForbiddenException } from '@nestjs/common';
import { Plan } from '../../users/enums/plan.enum';
import { ErrorMessages } from '../constants/error-messages';
import {
  defaultCodeForStatus,
  errorCodeEntries,
  errorCodeForMessage,
  planRequiredException,
} from './error-codes';

/** Todos os valores string de `ErrorMessages` (inclusive aninhados), com o caminho da chave. */
const collectMessages = (obj: Record<string, unknown>, prefix = ''): [string, string][] =>
  Object.entries(obj).flatMap(([key, value]) => {
    if (typeof value === 'string') return [[`${prefix}${key}`, value] as [string, string]];
    if (value && typeof value === 'object') {
      return collectMessages(value as Record<string, unknown>, `${prefix}${key}.`);
    }
    return [];
  });

describe('error-codes', () => {
  const messages = collectMessages(ErrorMessages);

  it('todo texto string de ErrorMessages é único (o mapa reverso não pode ser ambíguo)', () => {
    const texts = messages.map(([, text]) => text);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it.each(messages)('%s tem code no formato UPPER_SNAKE', (_key, text) => {
    expect(errorCodeForMessage(text)).toMatch(/^[A-Z][A-Z0-9_]*$/);
  });

  it('codes são únicos e cobrem todas as mensagens string', () => {
    const codes = messages.map(([, text]) => errorCodeForMessage(text));
    expect(new Set(codes).size).toBe(messages.length);
    expect(errorCodeEntries()).toHaveLength(messages.length);
  });

  it('chave aninhada NOT_FOUND.X → X_NOT_FOUND', () => {
    expect(errorCodeForMessage(ErrorMessages.NOT_FOUND.CARD)).toBe('CARD_NOT_FOUND');
    expect(errorCodeForMessage(ErrorMessages.NOT_FOUND.INVOICE_PAYMENT)).toBe(
      'INVOICE_PAYMENT_NOT_FOUND',
    );
  });

  it('chave simples → ela mesma', () => {
    expect(errorCodeForMessage(ErrorMessages.CONCURRENT_UPDATE)).toBe('CONCURRENT_UPDATE');
    expect(errorCodeForMessage(ErrorMessages.INVALID_TOKEN)).toBe('INVALID_TOKEN');
  });

  it('mensagem desconhecida → undefined', () => {
    expect(errorCodeForMessage('Validation failed (uuid is expected)')).toBeUndefined();
  });

  it('AUTH_FAILED (órfã do login REST removido, C4) não existe mais', () => {
    expect(ErrorMessages).not.toHaveProperty('AUTH_FAILED');
    expect(errorCodeForMessage('Authentication failed')).toBeUndefined();
  });

  it.each([
    [400, 'BAD_REQUEST'],
    [401, 'UNAUTHORIZED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [422, 'UNPROCESSABLE_ENTITY'],
    [429, 'TOO_MANY_REQUESTS'],
    [503, 'SERVICE_UNAVAILABLE'],
    [405, 'METHOD_NOT_ALLOWED'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [415, 'UNSUPPORTED_MEDIA_TYPE'],
    // 4xx sem mapeamento próprio nunca vira INTERNAL_ERROR
    [418, 'BAD_REQUEST'],
    [406, 'BAD_REQUEST'],
    [500, 'INTERNAL_ERROR'],
    [502, 'INTERNAL_ERROR'],
    [504, 'INTERNAL_ERROR'],
  ])('defaultCodeForStatus(%i) → %s', (status, code) => {
    expect(defaultCodeForStatus(status)).toBe(code);
  });

  describe('planRequiredException', () => {
    it('403 com code PLAN_REQUIRED, texto de ErrorMessages e details.requiredPlan', () => {
      const ex = planRequiredException(Plan.PREMIUM);

      expect(ex).toBeInstanceOf(ForbiddenException);
      expect(ex.getStatus()).toBe(403);
      expect(ex.message).toBe(ErrorMessages.PLAN_REQUIRED(Plan.PREMIUM));
      expect(ex.getResponse()).toEqual({
        statusCode: 403,
        code: 'PLAN_REQUIRED',
        message: ErrorMessages.PLAN_REQUIRED(Plan.PREMIUM),
        error: 'Forbidden',
        details: { requiredPlan: 'premium' },
      });
    });
  });
});
