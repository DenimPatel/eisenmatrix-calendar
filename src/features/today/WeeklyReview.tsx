import { ProgressRing } from '@/components/ui/ProgressRing';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ITEM_KIND_LABELS } from '@/lib/labels';
import { carryOverGroups, type RecentChange, type WeeklyReviewStats } from '@/domain/stats';
import type { Item, ItemKind, Occurrence } from '@/types';

const lbl = (s: React.ReactNode) => (
  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{s}</h3>
);
const bar = (pct: number, label: string) => {
  const w = Math.max(0, Math.min(100, pct));
  return (
    <div
      className="h-2 w-full overflow-hidden rounded-full bg-border"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(w)}
      aria-label={label}
    >
      <div className="h-full bg-accent" style={{ width: `${w}%` }} />
    </div>
  );
};
const rel = (ts: number, now: number) => {
  const m = Math.floor(Math.max(0, now - ts) / 60_000);
  const h = Math.floor(m / 60);
  return m < 1
    ? 'just now'
    : m < 60
      ? `${m}m ago`
      : h < 24
        ? `${h}h ago`
        : `${Math.floor(h / 24)}d ago`;
};

export interface WeeklyReviewProps {
  stats: WeeklyReviewStats;
  /** Overdue occurrences (newest first); groups are derived here from these rows. */
  carryOver: Occurrence[];
  /** True overdue total, which may exceed the materialized `carryOver` rows. */
  total: number;
  listNames: Map<string, string>;
  recent: RecentChange[];
  now: number;
  onOpen: (item: Item, occKey?: string | null) => void;
}

export function WeeklyReview({
  stats,
  carryOver,
  total,
  listNames,
  recent,
  now,
  onOpen,
}: WeeklyReviewProps) {
  const groups = carryOverGroups(carryOver, listNames);
  const { thisWeek, lastWeek, delta, streak, bills, habitAdherence } = stats;
  const empty = thisWeek.total === 0 && lastWeek.total === 0 && recent.length === 0;
  const chip = (
    <Badge tone={delta === 0 ? 'muted' : delta > 0 ? 'success' : 'danger'}>
      {delta === 0 ? '±0 pp' : `${delta > 0 ? '+' : '−'}${Math.abs(delta)}pp`}
    </Badge>
  );
  return (
    <section aria-label="Weekly review" className="card space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-fg">Weekly review</h2>
        {chip}
      </div>
      {empty && total === 0 ? (
        <p className="text-sm text-muted">No activity yet</p>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <ProgressRing
              value={thisWeek.rate}
              size={56}
              strokeWidth={5}
              ariaLabel={`This week: ${thisWeek.done} of ${thisWeek.total} done, ${thisWeek.rate}%`}
            />
            <div className="min-w-0 flex-1 space-y-1 text-sm">
              <div className="text-fg">
                <span className="font-medium">This week</span>{' '}
                <span className="text-muted">
                  {thisWeek.done}/{thisWeek.total} · {thisWeek.rate}%
                </span>
              </div>
              <div className="text-muted">
                Last week {lastWeek.done}/{lastWeek.total} · {lastWeek.rate}%
              </div>
              <div className="text-xs text-muted">{streak} day streak</div>
            </div>
          </div>
          <div className="space-y-2">
            {lbl('Bills paid')}
            {bills.length === 0 ? (
              <p className="text-sm text-muted">No bills due this week</p>
            ) : (
              bills.map((b) => (
                <div key={b.currency} className="space-y-1">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-fg">
                      {b.currency} · {b.paid}/{b.due} paid
                    </span>
                    <span className="text-muted">{b.pct}%</span>
                  </div>
                  {bar(b.pct, `${b.currency}: ${b.paid} of ${b.due} bills paid`)}
                </div>
              ))
            )}
          </div>
          <div className="space-y-1">
            {lbl('Habit adherence')}
            {habitAdherence.due === 0 ? (
              <p className="text-sm text-muted">No habits due this week</p>
            ) : (
              <>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-fg">
                    {habitAdherence.done}/{habitAdherence.due} done
                  </span>
                  <span className="text-muted">{habitAdherence.pct}%</span>
                </div>
                {bar(
                  habitAdherence.pct,
                  `Habits: ${habitAdherence.done} of ${habitAdherence.due} done`,
                )}
              </>
            )}
          </div>
          <div className="space-y-2">
            {lbl('Carry-over')}
            {groups.length === 0 ? (
              <p className="text-sm text-muted">Nothing carries over</p>
            ) : (
              <ul className="space-y-1.5">
                {groups.map((g) => (
                  <li
                    key={`${g.kind}|${g.listId ?? ''}`}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="min-w-0 truncate text-sm text-fg">
                      {ITEM_KIND_LABELS[g.kind as ItemKind] ?? g.kind} · {g.listName} · {g.count}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Open ${ITEM_KIND_LABELS[g.kind as ItemKind] ?? g.kind} in ${g.listName}`}
                      onClick={() => onOpen(g.item, g.occKey)}
                    >
                      Open
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="space-y-2">
            {lbl('Recent changes')}
            {recent.length === 0 ? (
              <p className="text-sm text-muted">No activity yet</p>
            ) : (
              <ul className="space-y-1.5">
                {recent.map((c) => (
                  <li key={`${c.item.id}-${c.entry.timestamp}-${c.entry.field}`}>
                    <button
                      type="button"
                      onClick={() => onOpen(c.item)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-1 py-1 text-left hover:bg-elevated focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <span className="min-w-0 truncate text-sm text-fg">
                        {c.label} “{c.item.title || 'Untitled'}”
                      </span>
                      <span className="shrink-0 text-xs text-muted">
                        {rel(c.entry.timestamp, now)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
