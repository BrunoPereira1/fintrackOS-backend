/**
 * Valores monetários em centavos inteiros, para somar/comparar sem erro de ponto flutuante.
 * Aceita string porque colunas `decimal` do Postgres chegam do driver como string ("200.00").
 */
export function toCents(value: number | string): number {
  return Math.round(Number(value) * 100);
}

/** Decimal do banco → centavos inteiros da API (exato, via `toCents`); `null` → `null`. */
export function toApiCents(value: string | number | null): number | null {
  return value === null ? null : toCents(value);
}

/** Centavos inteiros da API → string decimal de 2 casas para colunas `decimal` ('1250' → '12.50'). */
export function fromApiCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError('cents must be a safe integer');
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${cents < 0 ? '-' : ''}${whole}.${frac}`;
}

/**
 * Centavos inteiros da API → `number` decimal para a coluna `decimal(12,2)` (as entities tipam
 * dinheiro como `number`): `1250` → `12.5`. Único caminho de centavos para a entity — exato por
 * passar por `fromApiCents` (lança `RangeError` se não for inteiro seguro); nunca `cents / 100`.
 */
export function centsToDecimalNumber(cents: number): number {
  return Number(fromApiCents(cents));
}

/** Decimal de ativo (preço médio/quantidade) → `number` com no máximo `maxDecimals` casas. */
export function toApiDecimal(value: string | null | undefined, maxDecimals: number): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n)) {
    throw new RangeError(`invalid decimal value: ${value}`);
  }
  return Number(n.toFixed(maxDecimals));
}

export function sumCents<T>(list: readonly T[] | undefined, pick: (item: T) => number): number {
  return (list ?? []).reduce((acc, item) => acc + pick(item), 0);
}

/**
 * Divide um total em centavos em `parts` partes inteiras: `floor(total / parts)` em cada uma e
 * a diferença na **última** (Σ partes == total). Regra das parcelas (business-rules §5).
 */
export function splitCents(totalCents: number, parts: number): number[] {
  if (!Number.isInteger(parts) || parts < 1)
    throw new RangeError('parts must be a positive integer');
  if (!Number.isInteger(totalCents)) throw new RangeError('totalCents must be an integer');
  const base = Math.floor(totalCents / parts);
  return Array.from({ length: parts }, (_, i) =>
    i === parts - 1 ? totalCents - base * (parts - 1) : base,
  );
}
