import { isDeployedEnv, resolveAppEnv } from './app-env';

describe('resolveAppEnv', () => {
  it('assume development quando nada é informado', () => {
    expect(resolveAppEnv({})).toBe('development');
    expect(resolveAppEnv({ NODE_ENV: 'test' })).toBe('development');
    expect(resolveAppEnv({ NODE_ENV: 'development' })).toBe('development');
    expect(resolveAppEnv({ APP_ENV: '' })).toBe('development');
  });

  it.each(['development', 'staging', 'homologation', 'production'] as const)(
    'aceita APP_ENV=%s',
    (appEnv) => {
      expect(resolveAppEnv({ APP_ENV: appEnv })).toBe(appEnv);
      expect(resolveAppEnv({ APP_ENV: appEnv, NODE_ENV: 'production' })).toBe(appEnv);
    },
  );

  it('lança para APP_ENV inválido', () => {
    expect(() => resolveAppEnv({ APP_ENV: 'qa' })).toThrow(/APP_ENV/);
  });

  it('lança quando NODE_ENV=production e APP_ENV ausente', () => {
    expect(() => resolveAppEnv({ NODE_ENV: 'production' })).toThrow(/APP_ENV/);
  });

  describe('NODE_ENV=production com APP_ENV=development (F16)', () => {
    /**
     * Módulo carregado do zero em cada teste: o aviso é "uma vez por processo" (flag de módulo).
     * O `Logger` espiado é o da mesma instância isolada de `@nestjs/common`.
     */
    const fresh = () => {
      let mod!: typeof import('./app-env');
      let warn!: jest.SpyInstance;
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const common = require('@nestjs/common') as typeof import('@nestjs/common');
        warn = jest.spyOn(common.Logger.prototype, 'warn').mockImplementation(() => undefined);
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        mod = require('./app-env') as typeof import('./app-env');
      });
      return { resolve: mod.resolveAppEnv, warn };
    };

    afterEach(() => jest.restoreAllMocks());

    it('não falha (devolve development), mas avisa alto no boot', () => {
      const { resolve, warn } = fresh();
      expect(resolve({ NODE_ENV: 'production', APP_ENV: 'development' })).toBe('development');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/NODE_ENV=production.*APP_ENV=development/);
    });

    it('avisa uma vez só por processo, mesmo com várias leituras e objetos de env diferentes', () => {
      const { resolve, warn } = fresh();
      const env = { NODE_ENV: 'production', APP_ENV: ' development ' };
      resolve(env);
      resolve(env);
      // cópias do env (ex.: `{ ...process.env }`, `envReaderFrom(config)`) não repetem o aviso
      resolve({ ...env });
      resolve({ NODE_ENV: 'production', APP_ENV: 'development' });
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('outras combinações não avisam', () => {
      const { resolve, warn } = fresh();
      resolve({ NODE_ENV: 'production', APP_ENV: 'staging' });
      resolve({ NODE_ENV: 'development', APP_ENV: 'development' });
      resolve({ NODE_ENV: 'test' });
      expect(warn).not.toHaveBeenCalled();
    });
  });
});

describe('isDeployedEnv', () => {
  it('staging, homologation e production são implantados', () => {
    expect(isDeployedEnv('staging')).toBe(true);
    expect(isDeployedEnv('homologation')).toBe(true);
    expect(isDeployedEnv('production')).toBe(true);
  });

  it('development não é implantado', () => {
    expect(isDeployedEnv('development')).toBe(false);
  });
});
