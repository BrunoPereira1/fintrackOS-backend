import { registerDecorator, ValidationOptions } from 'class-validator';

/** Casas decimais de `value` na forma decimal, sem notação exponencial (`1e-7` → 7). */
function decimalPlacesOf(value: number): number {
  // `String(n)` é a menor representação decimal que identifica o double (37.42 → "37.42"; toFixed
  // exporia o ruído binário). Só usa notação exponencial abaixo de 1e-6 e a partir de 1e21.
  const [mantissa, exponent = '0'] = String(Math.abs(value)).split('e');
  const mantissaPlaces = mantissa.split('.')[1]?.length ?? 0;
  return Math.max(0, mantissaPlaces - Number(exponent));
}

/**
 * Número finito com no máximo `places` casas decimais. Substitui `@IsNumber({ maxDecimalPlaces })`,
 * que lança `TypeError` para números menores que 1e-6 (notação exponencial → 500). Combine com
 * `@IsNumber()` e publique `multipleOf` como o literal `1e-<places>` (ex.: `0.000001` para 6) no `@ApiProperty` (trava C21).
 */
export function MaxDecimalPlaces(
  places: number,
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (object: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'maxDecimalPlaces',
      target: object.constructor,
      propertyName: propertyName as string,
      constraints: [places],
      options: {
        message: '$property must have at most $constraint1 decimal places',
        ...validationOptions,
      },
      validator: {
        validate: (value: unknown, args) =>
          typeof value === 'number' &&
          Number.isFinite(value) &&
          decimalPlacesOf(value) <= (args?.constraints[0] as number),
      },
    });
  };
}
