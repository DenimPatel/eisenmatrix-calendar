import { useMemo } from 'react';
import { CheckCircle2, Plus, Receipt } from 'lucide-react';
import { useItems } from '@/hooks/useData';
import { useOccurrences } from '@/hooks/useOccurrences';
import { useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { sumRecordedPayments } from '@/domain/bills';
import { createItem } from '@/domain/itemFactory';
import { patchItem } from '@/domain/itemActions';
import { nextOccurrence } from '@/domain/recurrence';
import {
  addDays,
  endOfDay,
  endOfMonthDate,
  formatISODate,
  startOfDay,
  startOfMonth,
} from '@/lib/date';
import { cn } from '@/lib/cn';
import { isKind } from '@/lib/itemValidation';
import type { BillItem, Item, Occurrence } from '@/types';

async function markBillPaid(item: Item, occKey: string) {
  if (item.kind !== 'bill') return;
  const payments = { ...item.data.payments };
  if (payments[occKey]) delete payments[occKey];
  else payments[occKey] = { paidAt: Date.now(), amount: item.data.amount };
  await patchItem(
    item.id,
    { data: { ...item.data, payments } },
    { silent: true, trackHistory: false },
  );
}

/** How far back the Bills Overdue section looks for unpaid occurrences. */
const OVERDUE_LOOKBACK_DAYS = 366;

export function BillsView() {
  const items = useItems();
  const openEditor = useUiStore((s) => s.openEditor);
  const bills = useMemo(
    () => items.filter((i): i is BillItem => i.kind === 'bill' && !i.archivedAt),
    [items],
  );

  const now = new Date();
  const todayStart = startOfDay(now);
  const upcoming = useOccurrences(bills, todayStart, addDays(endOfDay(now), 60));

  // Unpaid occurrences before today (a year back, so last month's bills are
  // findable here). The month totals below span only the current month, so
  // cross-month overdue rows never enter them.
  const pastOccurrences = useOccurrences(
    bills,
    addDays(todayStart, -OVERDUE_LOOKBACK_DAYS),
    addDays(todayStart, -1),
  );
  const overdueBills = pastOccurrences.filter(
    (occ): occ is Occurrence & { item: BillItem } =>
      isKind('bill')(occ.item) &&
      occ.status !== 'cancelled' &&
      !occ.item.data.payments?.[occ.occKey],
  );

  // For each All bills card: the next upcoming occurrence when one exists,
  // otherwise the most recent past occurrence, with its paid state.
  const dueInfo = new Map<string, { occ: Occurrence; upcoming: boolean }>();
  for (const occ of pastOccurrences) {
    if (occ.item.kind === 'bill') dueInfo.set(occ.item.id, { occ, upcoming: false });
  }
  for (const bill of bills) {
    const next = nextOccurrence(bill, todayStart);
    if (next) dueInfo.set(bill.id, { occ: next, upcoming: true });
  }

  const monthOccurrences = useOccurrences(bills, startOfMonth(now), endOfMonthDate(now));
  const billOccurrences = useMemo(
    () =>
      monthOccurrences.filter((occ): occ is Occurrence & { item: BillItem } =>
        isKind('bill')(occ.item),
      ),
    [monthOccurrences],
  );
  const monthlyTotal = billOccurrences.reduce((sum, occ) => sum + occ.item.data.amount, 0);
  const monthlyPaid = sumRecordedPayments(monthOccurrences);

  const markPaid = (item: Item, occKey: string) => markBillPaid(item, occKey);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-fg">Bills</h1>
          <p className="text-sm text-muted">Track what's due and what's already paid.</p>
        </div>
        <Button
          variant="primary"
          size="sm"
          className="whitespace-nowrap"
          onClick={() => openEditor(createItem({ kind: 'bill', start: formatISODate(now) }))}
        >
          <Plus size={14} /> New bill
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="card p-4">
          <div className="text-xs text-muted">This month</div>
          <div className="text-2xl font-bold text-fg">
            {monthlyTotal.toLocaleString(undefined, {
              minimumFractionDigits: 0,
              maximumFractionDigits: 2,
            })}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-muted">Paid</div>
          <div className="text-2xl font-bold text-emerald-500">
            {monthlyPaid.toLocaleString(undefined, {
              minimumFractionDigits: 0,
              maximumFractionDigits: 2,
            })}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-muted">Remaining</div>
          <div className="text-2xl font-bold text-rose-500">
            {(monthlyTotal - monthlyPaid).toLocaleString(undefined, {
              minimumFractionDigits: 0,
              maximumFractionDigits: 2,
            })}
          </div>
        </div>
      </div>

      {bills.length === 0 ? (
        <EmptyState
          icon={<Receipt size={20} />}
          title="No bills yet"
          description="Add a recurring bill and mark each occurrence paid as it comes due."
        />
      ) : (
        <div className="space-y-4">
          {overdueBills.length > 0 && (
            <section className="card p-4">
              <h2 className="mb-3 text-sm font-semibold text-fg">Overdue</h2>
              <div className="space-y-2">
                {overdueBills.map((occ) => (
                  <div
                    key={`${occ.item.id}-${occ.occKey}`}
                    className="flex items-center gap-3 rounded-lg border border-border px-3 py-2"
                  >
                    <button
                      type="button"
                      onClick={() => void markPaid(occ.item, occ.occKey)}
                      aria-label="Mark paid"
                      aria-pressed={false}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border text-muted transition-colors hover:border-accent"
                    />
                    <button
                      type="button"
                      onClick={() => openEditor(occ.item, occ.occKey)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-sm font-medium text-fg">
                        {occ.item.title || occ.item.data.payee || 'Bill'}
                      </div>
                      <div className="text-xs text-muted">
                        {occ.occKey}
                        {occ.item.data.autopay ? ' · autopay' : ''}
                        {occ.item.data.account ? ` · ${occ.item.data.account}` : ''}
                      </div>
                    </button>
                    <span className="text-sm font-semibold text-fg">
                      {occ.item.data.currency} {occ.item.data.amount}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="card p-4">
            <h2 className="mb-3 text-sm font-semibold text-fg">Upcoming (60 days)</h2>
            <div className="space-y-2">
              {upcoming
                .filter((occ): occ is Occurrence & { item: BillItem } => isKind('bill')(occ.item))
                .map((occ) => {
                  const bill = occ.item;
                  const paid = !!bill.data.payments?.[occ.occKey];
                  return (
                    <div
                      key={`${bill.id}-${occ.occKey}`}
                      className="flex items-center gap-3 rounded-lg border border-border px-3 py-2"
                    >
                      <button
                        type="button"
                        onClick={() => void markPaid(bill, occ.occKey)}
                        aria-label={paid ? 'Mark unpaid' : 'Mark paid'}
                        aria-pressed={paid}
                        className={cn(
                          'flex h-7 w-7 items-center justify-center rounded-full border transition-colors',
                          paid
                            ? 'border-emerald-500 bg-emerald-500 text-white'
                            : 'border-border text-muted hover:border-accent',
                        )}
                      >
                        {paid && <CheckCircle2 size={14} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditor(bill, occ.occKey)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div
                          className={cn(
                            'truncate text-sm font-medium text-fg',
                            paid && 'text-muted line-through',
                          )}
                        >
                          {bill.title || bill.data.payee || 'Bill'}
                        </div>
                        <div className="text-xs text-muted">
                          {occ.occKey}
                          {bill.data.autopay ? ' · autopay' : ''}
                          {bill.data.account ? ` · ${bill.data.account}` : ''}
                        </div>
                      </button>
                      <span className="text-sm font-semibold text-fg">
                        {bill.data.currency} {bill.data.amount}
                      </span>
                    </div>
                  );
                })}
              {upcoming.length === 0 && (
                <p className="text-sm text-muted">Nothing due in the next 60 days.</p>
              )}
            </div>
          </section>

          <section className="card p-4">
            <h2 className="mb-3 text-sm font-semibold text-fg">All bills</h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {bills.map((bill) => {
                const info = dueInfo.get(bill.id);
                const paid = info ? !!bill.data.payments?.[info.occ.occKey] : false;
                return (
                  <button
                    key={bill.id}
                    type="button"
                    onClick={() => openEditor(bill)}
                    className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-left hover:bg-elevated"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-fg">
                        {bill.title || bill.data.payee || 'Bill'}
                      </div>
                      <div className="text-xs text-muted">
                        {bill.data.payee}
                        {bill.recurrence ? ' · recurring' : ''}
                      </div>
                      <div className="text-xs text-muted">
                        {info
                          ? `${info.upcoming ? 'Next due' : 'Last due'} ${info.occ.occKey}`
                          : 'No due date'}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <Badge tone="muted">
                        {bill.data.currency} {bill.data.amount}
                      </Badge>
                      {info && (
                        <Badge tone={paid ? 'success' : 'warning'}>
                          {paid ? 'Paid' : 'Unpaid'}
                        </Badge>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
