import { DateUtils } from 'typeorm/util/DateUtils';

/**
 * Coluna `date` → `YYYY-MM-DD`. Do driver chega como string 'YYYY-MM-DD'; em memória (entity
 * recém-criada/calculada) pode ser `Date` — nesse caso usa a data **local**, mesmo critério do
 * TypeORM ao gravar (`DateUtils.mixedDateToDateString`).
 */
export function toDateString(value: Date | string): string {
  return typeof value === 'string' ? value.slice(0, 10) : DateUtils.mixedDateToDateString(value);
}
