import { errorTag } from './error-tag';

describe('errorTag', () => {
  it('usa o code quando é string não vazia, nunca a mensagem', () => {
    const err = Object.assign(new Error('secret test@example.com'), { code: 'auth/x' });
    expect(errorTag(err)).toBe('auth/x');
  });

  it('sem code → nome do erro', () => {
    expect(errorTag(new TypeError('secret test@example.com'))).toBe('TypeError');
    expect(errorTag(Object.assign(new Error('m'), { code: '' }))).toBe('Error');
  });

  it.each([[undefined], [null], ['texto'], [{}], [{ code: 42, name: '' }]])(
    '%p → UnknownError',
    (value) => {
      expect(errorTag(value)).toBe('UnknownError');
    },
  );
});
