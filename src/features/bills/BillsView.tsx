import { useMemo, useState } from 'react';
import { CheckCircle2, Plus, Receipt } from 'lucide-react';
import { useItems } from '@/hooks/useData';
import { useOccurrences } from '@/hooks/useOccurrences';
import { useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { billForecastByCurrency, sumBillsByCurrency } from '@/domain/bills';
import { createItem } from '@/domain/itemFactory';
import { recordBillPayment, toggleBillPaid } from '@/domain/itemActions';
import { nextOccurrence } from '@/domain/recurrence';
import {
  addDays,
  calendarDaysBetween,
  endOfDay,
  endOfMonthDate,
  formatDisplayDate,
  formatISODate,
  nextMonthRange,
  relativeDayLabel,
  startOfDay,
  startOfMonth,
} from '@/lib/date';
import { cn } from '@/lib/cn';
import { formatMoney } from '@/lib/money';
import { isKind } from '@/lib/itemValidation';
import type { BillItem, Occurrence } from '@/types';

/** How far back the Bills Overdue section looks for unpaid occurrences. */
const OVERDUE_LOOKBACK_DAYS = 366;

function upcomingGroupLabel(date: Date, today: Date): 'Today' | 'This week' | 'Later' {
  const days = calendarDaysBetween(today, date);
  return days <= 0 ? 'Today' : days <= 6 ? 'This week' : 'Later';
}
function CurrencyTotals({
  totals,
  className,
}: {
  totals: ReadonlyMap<string, number>;
  className: string;
}) {
  if (totals.size === 0) return <div className={cn('text-2xl font-bold', className)}>—</div>;
  return (
    <div className={cn('space-y-1', className)}>
      {[...totals.entries()].map(([currency, total]) => (
        <div key={currency} className="text-xl font-bold">
          {formatMoney(total, currency)}
        </div>
      ))}
    </div>
  );
}

/** `Paid X of Y` from the recorded amount, flagged when it falls short of expected. */
function paidText(bill: BillItem, occKey: string): string | null {
  const payment = bill.data.payments?.[occKey];
  if (!payment) return null;
  const fmt = (n: number) => formatMoney(n, bill.data.currency);
  const label = `Paid ${fmt(payment.amount)} of ${fmt(bill.data.amount)}`;
  return payment.amount < bill.data.amount ? `Partly paid: ${label}` : label;
}

/** Inline amount editor for one occurrence, prefilled with the expected amount. */
function BillPaymentEditor({
  bill,
  occKey,
  onClose,
}: {
  bill: BillItem;
  occKey: string;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(String(bill.data.amount));
  const confirm = async () => {
    if (await recordBillPayment(bill, occKey, Number(amount))) onClose();
  };
  return (
    <form
      className="flex flex-wrap items-center gap-2 px-3 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        void confirm();
      }}
    >
      <span className="text-sm font-medium text-fg">{bill.title || bill.data.payee || 'Bill'}</span>
      <input
        aria-label="Payment amount"
        className="input h-8 w-28 text-sm"
        type="number"
        autoFocus
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <Button type="submit" variant="primary" size="sm">
        {bill.data.autopay ? 'Confirm autopay' : 'Confirm payment'}
      </Button>
      <Button variant="ghost" size="sm" onClick={onClose}>
        Cancel
      </Button>
    </form>
  );
}

export function BillsView() {
  const items = useItems();
  const [paying, setPaying] = useState<{ id: string; occKey: string; overdue: boolean } | null>(
    null,
  );
  const openEditor = useUiStore((s) => s.openEditor);
  const bills = useMemo(
    () => items.filter((i): i is BillItem => i.kind === 'bill' && !i.archivedAt),
    [items],
  );

  const now = new Date();
  const todayStart = startOfDay(now);
  const upcomingEnd = new Date(
    Math.max(addDays(endOfDay(now), 60).getTime(), nextMonthRange(now).end.getTime()),
  );
  const upcoming = useOccurrences(bills, todayStart, upcomingEnd);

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
  const {
    due: monthlyByCurrency,
    paid: monthlyPaidByCurrency,
    remaining: monthlyRemainingByCurrency,
  } = sumBillsByCurrency(monthOccurrences);

  const forecast = billForecastByCurrency(upcoming, pastOccurrences, now);
  const upcomingBills = upcoming.filter((occ): occ is Occurrence & { item: BillItem } =>
    isKind('bill')(occ.item),
  );
  const upcomingGroups = (['Today', 'This week', 'Later'] as const)
    .map((label) => ({
      label,
      occs: upcomingBills.filter((occ) => upcomingGroupLabel(occ.date, todayStart) === label),
    }))
    .filter((group) => group.occs.length > 0);

  const payingBill = bills.find((b) => paying && b.id === paying.id);
  const payEditor = payingBill && paying && (
    <div key={`${payingBill.id}-${paying.occKey}`} className="mt-2 rounded-lg border border-border">
      <BillPaymentEditor bill={payingBill} occKey={paying.occKey} onClose={() => setPaying(null)} />
    </div>
  );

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
          <CurrencyTotals totals={monthlyByCurrency} className="text-fg" />
        </div>
        <div className="card p-4">
          <div className="text-xs text-muted">Paid</div>
          <CurrencyTotals totals={monthlyPaidByCurrency} className="text-emerald-500" />
        </div>
        <div className="card p-4">
          <div className="text-xs text-muted">Remaining</div>
          <CurrencyTotals totals={monthlyRemainingByCurrency} className="text-rose-500" />
        </div>
      </div>

      {bills.length === 0 ? (
        <EmptyState
          icon={<Receipt size={20} />}
          title="No bills yet"
          description="Tap New bill to add a recurring bill and mark each occurrence paid as it comes due."
          action={
            <Button
              variant="primary"
              size="sm"
              onClick={() => openEditor(createItem({ kind: 'bill', start: formatISODate(now) }))}
            >
              <Plus size={14} /> New bill
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {(
              [
                ['Next 30 days', forecast.next30, 'text-fg'],
                ['Next month', forecast.nextMonth, 'text-fg'],
                ['Overdue total', forecast.overdue, 'text-rose-500'],
              ] as const
            ).map(([label, totals, className]) => (
              <div key={label} className="card p-4">
                <div className="text-xs text-muted">{label}</div>
                <CurrencyTotals totals={totals} className={className} />
              </div>
            ))}
          </div>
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
                      onClick={() =>
                        setPaying({ id: occ.item.id, occKey: occ.occKey, overdue: true })
                      }
                      aria-label={occ.item.data.autopay ? 'Confirm autopay' : 'Mark paid'}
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
                      {formatMoney(occ.item.data.amount, occ.item.data.currency)}
                    </span>
                  </div>
                ))}
              </div>
              {paying?.overdue && payEditor}
            </section>
          )}

          <section className="card p-4">
            <h2 className="mb-3 text-sm font-semibold text-fg">Upcoming (60 days)</h2>
            <div className="space-y-2">
              {upcomingGroups.map((group) => (
                <div key={group.label} className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                    {group.label}
                  </h3>
                  {group.occs.map((occ) => {
                    const bill = occ.item;
                    const payment = bill.data.payments?.[occ.occKey];
                    const paid = !!payment;
                    return (
                      <div
                        key={`${bill.id}-${occ.occKey}`}
                        className="flex items-center gap-3 rounded-lg border border-border px-3 py-2"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            paid
                              ? void toggleBillPaid(bill, occ.occKey)
                              : setPaying({ id: bill.id, occKey: occ.occKey, overdue: false })
                          }
                          aria-label={
                            paid
                              ? 'Mark unpaid'
                              : bill.data.autopay
                                ? 'Confirm autopay'
                                : 'Mark paid'
                          }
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
                            {formatDisplayDate(occ.date)} · {relativeDayLabel(occ.date, todayStart)}
                            {bill.data.autopay ? ' · autopay' : ''}
                            {bill.data.account ? ` · ${bill.data.account}` : ''}
                          </div>
                        </button>
                        <span className="shrink-0 text-sm font-semibold text-fg">
                          {paidText(bill, occ.occKey) ??
                            formatMoney(bill.data.amount, bill.data.currency)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
              {upcomingBills.length === 0 && (
                <p className="text-sm text-muted">Nothing due in the next 60 days.</p>
              )}
            </div>
            {paying && !paying.overdue && payEditor}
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
                        {formatMoney(bill.data.amount, bill.data.currency)}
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
