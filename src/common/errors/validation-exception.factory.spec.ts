import { BadRequestException } from '@nestjs/common';
import { ValidationError } from 'class-validator';
import { validationExceptionFactory } from './validation-exception.factory';

const error = (
  property: string,
  constraints?: Record<string, string>,
  children: ValidationError[] = [],
): ValidationError => Object.assign(new ValidationError(), { property, constraints, children });

describe('validationExceptionFactory', () => {
  it('400 VALIDATION_FAILED com message array e errors por constraint', () => {
    const ex = validationExceptionFactory([
      error('name', { isString: 'name must be a string' }),
      error('extra', { whitelistValidation: 'property extra should not exist' }),
    ]);

    expect(ex).toBeInstanceOf(BadRequestException);
    expect(ex.getStatus()).toBe(400);
    expect(ex.getResponse()).toEqual({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: ['name must be a string', 'property extra should not exist'],
      error: 'Bad Request',
      errors: [
        { field: 'name', constraint: 'isString', message: 'name must be a string' },
        {
          field: 'extra',
          constraint: 'whitelistValidation',
          message: 'property extra should not exist',
        },
      ],
    });
  });

  it('erros aninhados viram caminho com ponto (items.0.amount)', () => {
    const ex = validationExceptionFactory([
      error('items', undefined, [
        error('0', undefined, [error('amount', { isInt: 'amount must be an integer number' })]),
      ]),
    ]);

    const body = ex.getResponse() as { errors: unknown[]; message: string[] };
    expect(body.errors).toEqual([
      {
        field: 'items.0.amount',
        constraint: 'isInt',
        message: 'items.0.amount must be an integer number',
      },
    ]);
    // Mesmo texto que o ValidationPipe do Nest produz (prependConstraintsWithParentProp)
    expect(body.message).toEqual(['items.0.amount must be an integer number']);
  });

  it('dois itens do array violando a mesma regra → duas mensagens distintas', () => {
    const tooLong = { maxLength: 'name must be shorter than or equal to 255 characters' };
    const ex = validationExceptionFactory([
      error('items', undefined, [
        error('0', undefined, [error('name', tooLong)]),
        error('1', undefined, [error('name', tooLong)]),
      ]),
    ]);

    const body = ex.getResponse() as {
      errors: { field: string; message: string }[];
      message: string[];
    };
    expect(body.message).toEqual([
      'items.0.name must be shorter than or equal to 255 characters',
      'items.1.name must be shorter than or equal to 255 characters',
    ]);
    expect(body.errors.map((e) => e.field)).toEqual(['items.0.name', 'items.1.name']);
    expect(body.errors.map((e) => e.message)).toEqual(body.message);
  });

  it('várias constraints no mesmo campo geram uma entrada cada', () => {
    const ex = validationExceptionFactory([
      error('totalAmountCents', { isInt: 'must be int', min: 'must be >= 1' }),
    ]);

    const body = ex.getResponse() as { errors: unknown[] };
    expect(body.errors).toHaveLength(2);
  });
});
