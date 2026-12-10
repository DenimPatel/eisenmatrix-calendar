import { describe, expect, it } from 'vitest';
import { sumBillsByCurrency, sumRecordedPayments } from './bills';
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
