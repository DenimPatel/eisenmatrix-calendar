/** Uppercase/trim a stored currency code so grouping keys match display codes. */
export function normalizeCurrencyCode(currency: string): string {
  return currency.trim().toUpperCase();
}

/**
 * Format `amount` in `currency` via Intl (correct symbol/minor units, e.g.
 * JPY 0dp). Invalid codes (Intl throws RangeError) fall back to `CODE amount`.
 */
export function formatMoney(amount: number, currency: string, locale?: string): string {
  const code = normalizeCurrencyCode(currency);
  if (code && Number.isFinite(amount)) {
    try {
      return new Intl.NumberFormat(locale, { style: 'currency', currency: code }).format(amount);
    } catch {
      // Invalid currency code — fall through to CODE + amount.
    }
  }
  const plain = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
  return code ? `${code} ${plain}` : plain;
}
