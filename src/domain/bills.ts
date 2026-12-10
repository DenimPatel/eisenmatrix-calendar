import { addDays, formatISODate, nextMonthRange } from '@/lib/date';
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
type ForecastOccurrence = Pick<Occurrence, 'item' | 'occKey' | 'status'>;

export interface BillForecastByCurrency {
  next30: Map<string, number>;
  nextMonth: Map<string, number>;
  overdue: Map<string, number>;
}
function isUnpaidBillOcc(occ: ForecastOccurrence): boolean {
  return (
    occ.item.kind === 'bill' &&
    occ.status !== 'done' &&
    occ.status !== 'cancelled' &&
    !occ.item.data.payments?.[occ.occKey]
  );
}

/** Unpaid per-currency totals: next 30d, next month, overdue. Paid/done/cancelled excluded. */
export function billForecastByCurrency(
  upcoming: ForecastOccurrence[],
  overdue: ForecastOccurrence[],
  today: Date,
): BillForecastByCurrency {
  const todayKey = formatISODate(today);
  const lastNext30Key = formatISODate(addDays(today, 30));
  const month = nextMonthRange(today);
  const nextMonthStartKey = formatISODate(month.start);
  const nextMonthEndKey = formatISODate(month.end);
  const next30 = new Map<string, number>();
  const nextMonth = new Map<string, number>();
  const overdueTotals = new Map<string, number>();
  const add = (map: Map<string, number>, occ: ForecastOccurrence) => {
    if (occ.item.kind !== 'bill') return;
    const code = normalizeCurrencyCode(occ.item.data.currency);
    map.set(code, (map.get(code) ?? 0) + occ.item.data.amount);
  };
  for (const occ of upcoming) {
    if (!isUnpaidBillOcc(occ)) continue;
    if (occ.occKey >= todayKey && occ.occKey <= lastNext30Key) add(next30, occ);
    if (occ.occKey >= nextMonthStartKey && occ.occKey <= nextMonthEndKey) add(nextMonth, occ);
  }
  for (const occ of overdue) {
    if (occ.occKey < todayKey && isUnpaidBillOcc(occ)) add(overdueTotals, occ);
  }
  const sorted = (map: Map<string, number>) =>
    new Map([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
  return { next30: sorted(next30), nextMonth: sorted(nextMonth), overdue: sorted(overdueTotals) };
}
