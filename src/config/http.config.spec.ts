import { isSwaggerEnabled, parseTrustProxy } from './http.config';

describe('parseTrustProxy', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['1', 1],
    ['2', 2],
    ['true', true],
    ['loopback', 'loopback'],
  ])('%p → %p', (input, expected) => {
    expect(parseTrustProxy(input)).toBe(expected);
  });
});

describe('isSwaggerEnabled', () => {
  it('habilita fora de produção', () => {
    expect(isSwaggerEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(isSwaggerEnabled({})).toBe(true);
  });

  it('habilita em staging e homologation (mesmo com NODE_ENV=production)', () => {
    expect(isSwaggerEnabled({ NODE_ENV: 'production', APP_ENV: 'staging' })).toBe(true);
    expect(isSwaggerEnabled({ NODE_ENV: 'production', APP_ENV: 'homologation' })).toBe(true);
  });

  it('desabilita em produção, salvo SWAGGER_ENABLED=true', () => {
    const base = { NODE_ENV: 'production', APP_ENV: 'production' };
    expect(isSwaggerEnabled(base)).toBe(false);
    expect(isSwaggerEnabled({ ...base, SWAGGER_ENABLED: 'false' })).toBe(false);
    expect(isSwaggerEnabled({ ...base, SWAGGER_ENABLED: 'true' })).toBe(true);
  });

  it.each(['development', 'staging', 'homologation'])(
    'SWAGGER_ENABLED=false explícito desliga em %s',
    (appEnv) => {
      const env = { NODE_ENV: 'production', APP_ENV: appEnv };
      expect(isSwaggerEnabled({ ...env, SWAGGER_ENABLED: 'false' })).toBe(false);
      expect(isSwaggerEnabled({ ...env, SWAGGER_ENABLED: ' FALSE ' })).toBe(false);
      expect(isSwaggerEnabled(env)).toBe(true);
      expect(isSwaggerEnabled({ ...env, SWAGGER_ENABLED: '' })).toBe(true);
    },
  );
});
