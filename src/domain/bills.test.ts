import { describe, expect, it } from 'vitest';
import { billForecastByCurrency, sumBillsByCurrency, sumRecordedPayments } from './bills';
import { createItem } from './itemFactory';
import type { BillItem } from '@/types';

const OCC_KEY = '2026-10-01';

function bill(amount: number, payment?: number, currency = 'USD'): BillItem {
  return createItem({
    kind: 'bill',
    start: OCC_KEY,
    data: {
      amount,
      currency,
      payments: payment === undefined ? {} : { [OCC_KEY]: { paidAt: Date.now(), amount: payment } },
    },
  }) as BillItem;
}

describe('sumRecordedPayments', () => {
  it('sums each recorded payment amount and ignores bills without payments', () => {
    const electricity = bill(100, 42.5);
    const internet = bill(60, 65);
    const water = bill(30);

    const occurrences = [electricity, internet, water].map((item) => ({ item, occKey: OCC_KEY }));

    expect(sumRecordedPayments(occurrences)).toBe(107.5);
  });

  it('does not use the currently edited bill amount', () => {
    const rent = bill(1000, 750);
    const edited = {
      ...rent,
      data: { ...rent.data, amount: 1200 },
    };

    expect(sumRecordedPayments([{ item: edited, occKey: OCC_KEY }])).toBe(750);
  });
});

describe('sumBillsByCurrency', () => {
  it('keeps USD/EUR/JPY due, paid and remaining separate', () => {
    const occurrences = [
      { item: bill(100, 40, 'USD'), occKey: OCC_KEY },
      { item: bill(25, undefined, 'usd'), occKey: OCC_KEY },
      { item: bill(50, 50, 'EUR'), occKey: OCC_KEY },
      { item: bill(1000, undefined, 'JPY'), occKey: OCC_KEY },
    ];

    const totals = sumBillsByCurrency(occurrences);

    expect(totals.due).toEqual(
      new Map([
        ['EUR', 50],
        ['JPY', 1000],
        ['USD', 125],
      ]),
    );
    expect(totals.paid).toEqual(
      new Map([
        ['EUR', 50],
        ['JPY', 0],
        ['USD', 40],
      ]),
    );
    expect(totals.remaining).toEqual(
      new Map([
        ['EUR', 0],
        ['JPY', 1000],
        ['USD', 85],
      ]),
    );
  });
});
function forecastOcc(
  occKey: string,
  amount: number,
  currency = 'USD',
  payment?: number,
  status: 'todo' | 'done' | 'cancelled' = 'todo',
) {
  const item = bill(amount, payment, currency);
  if (payment !== undefined)
    item.data.payments = { [occKey]: { paidAt: Date.now(), amount: payment } };
  return { item, occKey, status };
}
describe('billForecastByCurrency (#158)', () => {
  it('buckets unpaid per currency, excluding paid/done/cancelled and overdue from next-30', () => {
    const old = forecastOcc('2026-01-10', 40);
    const f = billForecastByCurrency(
      [
        old,
        forecastOcc('2026-01-15', 100),
        forecastOcc('2026-01-16', 50, 'EUR'),
        forecastOcc('2026-01-20', 10, 'USD', 10),
        forecastOcc('2026-01-21', 5, 'USD', undefined, 'done'),
        forecastOcc('2026-01-22', 6, 'USD', undefined, 'cancelled'),
        forecastOcc('2026-02-10', 70),
        forecastOcc('2026-02-28', 30, 'EUR'),
        forecastOcc('2026-03-01', 999),
      ],
      [old, forecastOcc('2026-01-09', 20, 'EUR', 20), forecastOcc('2025-12-01', 15, 'EUR')],
      new Date(2026, 0, 15),
    );
    expect(Object.fromEntries(f.next30)).toEqual({ EUR: 50, USD: 170 });
    expect(Object.fromEntries(f.nextMonth)).toEqual({ EUR: 30, USD: 70 });
    expect(Object.fromEntries(f.overdue)).toEqual({ EUR: 15, USD: 40 });
  });
});
