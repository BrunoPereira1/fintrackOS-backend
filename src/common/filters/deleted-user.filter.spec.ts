import { ArgumentsHost, UnauthorizedException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { DeletedUserFilter } from './deleted-user.filter';
import { ErrorMessages } from '../constants/error-messages';
import { ApiErrorFilter } from '../errors/api-error.filter';

const queryError = (code: string, constraint: string): QueryFailedError =>
  new QueryFailedError('INSERT', [], Object.assign(new Error('pg'), { code, constraint }));

describe('DeletedUserFilter', () => {
  let filter: DeletedUserFilter;
  let formatCatch: jest.SpyInstance;
  const host = {} as ArgumentsHost;

  beforeEach(() => {
    filter = new DeletedUserFilter();
    // O corpo final (com `code`) é montado pelo filtro de formato (C2)
    formatCatch = jest.spyOn(ApiErrorFilter.prototype, 'catch').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('é um ApiErrorFilter (a resposta segue o formato { statusCode, code, message, error })', () => {
    expect(filter).toBeInstanceOf(ApiErrorFilter);
  });

  it('23503 em FK_transactions_user vira 401 INVALID_TOKEN', () => {
    filter.catch(queryError('23503', 'FK_transactions_user'), host);

    expect(formatCatch).toHaveBeenCalledTimes(1);
    const [delegated, passedHost] = formatCatch.mock.calls[0] as [unknown, ArgumentsHost];
    expect(delegated).toBeInstanceOf(UnauthorizedException);
    expect((delegated as UnauthorizedException).message).toBe(ErrorMessages.INVALID_TOKEN);
    expect(passedHost).toBe(host);
  });

  it.each([
    ['23503', 'FK_cost_splits_contact'],
    ['23505', 'FK_transactions_user'],
    ['23505', 'IDX_users_email'],
  ])('%s em %s segue para o filtro de formato sem tradução', (code, constraint) => {
    const err = queryError(code, constraint);

    filter.catch(err, host);

    expect(formatCatch).toHaveBeenCalledWith(err, host);
  });
});
