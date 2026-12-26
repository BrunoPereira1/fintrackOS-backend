/** Mês de fatura `YYYY-MM` (path params). Sem flags: o `pattern` do OpenAPI é `MONTH_REGEX.source`. */
export const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
export const MONTH_MESSAGE = 'month must be in the format YYYY-MM';
