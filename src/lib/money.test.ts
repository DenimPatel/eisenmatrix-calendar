import { describe, expect, it } from 'vitest';
import { formatMoney } from './money';

describe('formatMoney', () => {
  it('uses symbol and minor units for USD/EUR', () => {
    expect(formatMoney(100, 'USD', 'en-US')).toBe('$100.00');
    expect(formatMoney(100.5, 'eur', 'en-US')).toBe('€100.50');
  });

  it('formats JPY with 0 decimal places', () => {
    expect(formatMoney(1000, 'JPY', 'en-US')).toBe('¥1,000');
    expect(formatMoney(100.4, 'JPY', 'en-US')).toBe('¥100');
  });

  it('falls back to CODE + amount for invalid codes', () => {
    expect(formatMoney(100.5, 'US', 'en-US')).toBe('US 100.5');
    expect(formatMoney(100, 'NOPE!', 'en-US')).toBe('NOPE! 100');
    expect(formatMoney(42, '', 'en-US')).toBe('42');
  });
});
