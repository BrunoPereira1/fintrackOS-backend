import { IsNumber, validateSync } from 'class-validator';
import { MAX_ASSET_DECIMAL } from '../money-limits';
import { MaxDecimalPlaces } from './max-decimal-places.decorator';

class Sample {
  @MaxDecimalPlaces(6)
  value!: unknown;
}

class Combined {
  @IsNumber()
  @MaxDecimalPlaces(6)
  value!: unknown;
}

const errorsFor = (value: unknown, Cls: new () => { value: unknown } = Sample) => {
  const dto = new Cls();
  dto.value = value;
  return validateSync(dto);
};

describe('MaxDecimalPlaces', () => {
  it.each([0, -0, 0.000001, 885.7, 37.42, 100, MAX_ASSET_DECIMAL, 1.123456])(
    'aceita %p',
    (value) => {
      expect(errorsFor(value)).toEqual([]);
    },
  );

  it.each([0.0000001, 1e-7, 1.1234567, 5e-324])(
    'rejeita %p (mais de 6 casas) sem lançar',
    (value) => {
      const errors = errorsFor(value);
      expect(errors).toHaveLength(1);
      expect(Object.keys(errors[0].constraints ?? {})).toEqual(['maxDecimalPlaces']);
      expect(Object.values(errors[0].constraints ?? {})[0]).toBe(
        'value must have at most 6 decimal places',
      );
    },
  );

  it.each([NaN, Infinity, -Infinity, '1.5', null, undefined, {}, true])(
    'rejeita %p (não é número finito) sem lançar',
    (value) => {
      expect(() => errorsFor(value)).not.toThrow();
      expect(errorsFor(value)).toHaveLength(1);
    },
  );

  it('combinado com @IsNumber(): 1e-7 vira erro de validação, não TypeError', () => {
    expect(() => errorsFor(1e-7, Combined)).not.toThrow();
    expect(errorsFor(1e-7, Combined)).toHaveLength(1);
    expect(errorsFor(0.5, Combined)).toEqual([]);
  });

  it('respeita o número de casas informado', () => {
    class Two {
      @MaxDecimalPlaces(2)
      value!: unknown;
    }
    expect(errorsFor(1.25, Two)).toEqual([]);
    expect(errorsFor(1.255, Two)).toHaveLength(1);
  });
});
