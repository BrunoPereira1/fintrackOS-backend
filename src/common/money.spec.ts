import { centsToDecimalNumber, splitCents, sumCents, toCents } from './money';
import { MAX_MONEY_CENTS } from './money-limits';

describe('centsToDecimalNumber (centavos da API → number decimal da coluna)', () => {
  it.each([
    [1250, 12.5],
    [1, 0.01],
    [29, 0.29],
    [0, 0],
    [123456789, 1234567.89],
    [MAX_MONEY_CENTS, 9999999999.99],
  ])('%i → %d, e volta exato por toCents', (cents, decimal) => {
    expect(centsToDecimalNumber(cents)).toBe(decimal);
    expect(toCents(centsToDecimalNumber(cents))).toBe(cents);
  });

  it('rejeita valor que não é inteiro seguro (nunca cents / 100 silencioso)', () => {
    expect(() => centsToDecimalNumber(12.5)).toThrow(RangeError);
    expect(() => centsToDecimalNumber(NaN)).toThrow(RangeError);
  });
});

describe('money', () => {
  it('converte número e string decimal do Postgres para centavos', () => {
    expect(toCents(200)).toBe(20000);
    expect(toCents('200.00')).toBe(20000);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents('33.34')).toBe(3334);
  });

  it('soma em centavos, tratando lista vazia/ausente como zero', () => {
    expect(sumCents([{ v: '0.10' }, { v: 0.2 }], (x) => toCents(x.v))).toBe(30);
    expect(sumCents(undefined, () => 1)).toBe(0);
  });

  describe('splitCents', () => {
    it('divide com floor e põe o resto na última parte (Σ partes == total)', () => {
      expect(splitCents(10000, 3)).toEqual([3333, 3333, 3334]);
      expect(splitCents(10001, 1)).toEqual([10001]);
      expect(splitCents(1, 3)).toEqual([0, 0, 1]);
      expect(splitCents(60000, 3)).toEqual([20000, 20000, 20000]);
    });

    it.each([0, -1, 1.5])('quantidade de partes inválida (%s) → erro', (parts) => {
      expect(() => splitCents(100, parts)).toThrow(RangeError);
    });

    it('total não inteiro (não está em centavos) → erro', () => {
      expect(() => splitCents(10.5, 2)).toThrow(RangeError);
    });
  });
});
