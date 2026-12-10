import { normalizeCurrencyCode } from '@/lib/money';
import type { Occurrence } from '@/types';

type PaymentOccurrence = Pick<Occurrence, 'item' | 'occKey'>;

export function sumRecordedPayments(occurrences: PaymentOccurrence[]): number {
  return occurrences.reduce((sum, { item, occKey }) => {
    if (item.kind !== 'bill') return sum;
    return sum + (item.data.payments?.[occKey]?.amount ?? 0);
  }, 0);
}

export interface BillTotalsByCurrency {
  due: Map<string, number>;
  paid: Map<string, number>;
  remaining: Map<string, number>;
}

/** Per-currency due/paid/remaining totals — currencies are never summed together. */
export function sumBillsByCurrency(occurrences: PaymentOccurrence[]): BillTotalsByCurrency {
  const due = new Map<string, number>();
  const paid = new Map<string, number>();
  for (const { item, occKey } of occurrences) {
    if (item.kind !== 'bill') continue;
    const code = normalizeCurrencyCode(item.data.currency);
    due.set(code, (due.get(code) ?? 0) + item.data.amount);
    paid.set(code, (paid.get(code) ?? 0) + (item.data.payments?.[occKey]?.amount ?? 0));
  }
  const byCurrency = (map: Map<string, number>) =>
    new Map([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
  const remaining = new Map(
    [...due.keys()].map((code) => [code, (due.get(code) ?? 0) - (paid.get(code) ?? 0)]),
  );
  return { due: byCurrency(due), paid: byCurrency(paid), remaining: byCurrency(remaining) };
}
