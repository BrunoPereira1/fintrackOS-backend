import { withTimeout } from './with-timeout';

describe('withTimeout', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const timeoutError = () => Object.assign(new Error('timed out'), { code: 'x/timeout' });

  it('resolve com o valor quando o trabalho termina antes do prazo', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, timeoutError)).resolves.toBe(42);
  });

  it('repassa a rejeição original antes do prazo', async () => {
    const err = new Error('boom');
    await expect(withTimeout(Promise.reject(err), 1000, timeoutError)).rejects.toBe(err);
  });

  it('rejeita com o erro de onTimeout quando passa do prazo', async () => {
    const pending = withTimeout(new Promise<never>(() => undefined), 1000, timeoutError);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'x/timeout' });
    jest.advanceTimersByTime(1000);
    await assertion;
  });

  it('não deixa timer pendente depois de resolver', async () => {
    await withTimeout(Promise.resolve('ok'), 1000, timeoutError);
    expect(jest.getTimerCount()).toBe(0);
  });
});
