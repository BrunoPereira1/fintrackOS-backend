import { buildCorsOptions, DEV_DEFAULT_CORS_ORIGINS, parseCorsOrigins } from './cors.config';

describe('parseCorsOrigins', () => {
  const deployed = { NODE_ENV: 'production', APP_ENV: 'staging' };

  it('lê a lista separada por vírgula, com trim e sem itens vazios', () => {
    expect(
      parseCorsOrigins({
        ...deployed,
        CORS_ORIGINS: ' https://app.example.com , ,https://admin.example.com,',
      }),
    ).toEqual(['https://app.example.com', 'https://admin.example.com']);
  });

  it('aceita CORS_ORIGIN como alias legado', () => {
    expect(parseCorsOrigins({ ...deployed, CORS_ORIGIN: 'https://app.example.com' })).toEqual([
      'https://app.example.com',
    ]);
  });

  it('CORS_ORIGINS tem precedência sobre o alias CORS_ORIGIN', () => {
    expect(
      parseCorsOrigins({
        ...deployed,
        CORS_ORIGINS: 'https://novo.example.com',
        CORS_ORIGIN: 'https://legado.example.com',
      }),
    ).toEqual(['https://novo.example.com']);
  });

  it.each([['*'], ['https://app.example.com,*']])('"%s" → erro (curinga proibido)', (value) => {
    expect(() => parseCorsOrigins({ CORS_ORIGINS: value })).toThrow(/\*/);
    expect(() => parseCorsOrigins({ ...deployed, CORS_ORIGINS: value })).toThrow(/\*/);
  });

  it('staging com http:// → erro', () => {
    expect(() => parseCorsOrigins({ ...deployed, CORS_ORIGINS: 'http://app.example.com' })).toThrow(
      /https/,
    );
  });

  it.each([['https://app.example.com/'], ['https://app.example.com/path'], ['app.example.com']])(
    'implantado com origem que não é só esquema+host ("%s") → erro',
    (value) => {
      expect(() => parseCorsOrigins({ ...deployed, CORS_ORIGINS: value })).toThrow();
    },
  );

  it.each([
    ['staging', { NODE_ENV: 'production', APP_ENV: 'staging' }],
    ['homologation', { APP_ENV: 'homologation' }],
    ['production', { NODE_ENV: 'production', APP_ENV: 'production' }],
  ])('%s sem a variável (ou só com espaços/vírgulas) → erro', (_name, env) => {
    expect(() => parseCorsOrigins(env)).toThrow(/CORS_ORIGINS/);
    expect(() => parseCorsOrigins({ ...env, CORS_ORIGINS: ' , ' })).toThrow(/CORS_ORIGINS/);
  });

  it('development sem a variável → origens locais padrão', () => {
    expect(parseCorsOrigins({})).toEqual(['http://localhost:5173', 'http://localhost:3000']);
    expect(parseCorsOrigins({ APP_ENV: 'development', CORS_ORIGINS: '' })).toEqual(
      DEV_DEFAULT_CORS_ORIGINS,
    );
  });

  it('development aceita http:// e porta explícita', () => {
    expect(parseCorsOrigins({ CORS_ORIGINS: 'http://192.168.0.10:5173' })).toEqual([
      'http://192.168.0.10:5173',
    ]);
  });

  it('development rejeita valor que não é origem (path)', () => {
    expect(() => parseCorsOrigins({ CORS_ORIGINS: 'http://localhost:5173/app' })).toThrow();
  });

  it('propaga erro de APP_ENV inválido', () => {
    expect(() => parseCorsOrigins({ APP_ENV: 'prod' })).toThrow(/APP_ENV/);
  });
});

describe('buildCorsOptions', () => {
  const options = buildCorsOptions(['https://app.example.com']);

  const check = (origin: string | undefined) =>
    new Promise<boolean>((resolve, reject) => {
      const fn = options.origin as (
        origin: string | undefined,
        cb: (err: Error | null, allow?: boolean) => void,
      ) => void;
      fn(origin, (err, allow) => (err ? reject(err) : resolve(allow === true)));
    });

  it('libera só origens da allowlist', async () => {
    await expect(check('https://app.example.com')).resolves.toBe(true);
    await expect(check('https://evil.example.com')).resolves.toBe(false);
  });

  it('requisição sem Origin (app nativo, curl) não recebe cabeçalhos CORS, mas não é erro', async () => {
    await expect(check(undefined)).resolves.toBe(false);
  });

  it('usa os valores fixos do contrato', () => {
    expect(options).toMatchObject({
      credentials: false,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Accept-Language'],
      exposedHeaders: ['Retry-After'],
      maxAge: 600,
    });
  });
});
