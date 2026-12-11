import { useMemo, useState } from 'react';
import {
  addDays,
  calendarDaysBetween,
  endOfDay,
  formatDisplayDate,
  formatISODate,
} from '@/lib/date';
import { useItems, useLists, useSetting } from '@/hooks/useData';
import { settingsRepo } from '@/db/repository';
import { loadSampleData } from '@/lib/sampleData';
import { DEFAULT_SETTINGS, type AppSettings } from '@/types';
import { useOccurrences } from '@/hooks/useOccurrences';
import { useTodayKey } from '@/hooks/useTodayKey';
import { useUiStore } from '@/store/useUiStore';
import { ItemCard } from '@/features/item/ItemCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { ProgressRing } from '@/components/ui/ProgressRing';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { createItem } from '@/domain/itemFactory';
import {
  patchItem,
  toggleDone,
  toggleHabitOccurrence,
  updateOccurrence,
} from '@/domain/itemActions';
import {
  goalProgress,
  habitPeriodProgress,
  habitStreak,
  weeklyReviewStats,
  recentChanges,
  overdueOccurrences,
} from '@/domain/stats';
import { selectNextUp } from '@/domain/nextUp';
import { parseLocalDate } from '@/lib/date';
import { streakUnit } from '@/lib/labels';
import { cn } from '@/lib/cn';
import { formatMoney } from '@/lib/money';
import { CheckCircle2, ChevronDown, Plus, Sparkles, TriangleAlert, X } from 'lucide-react';
import type { BillItem, HabitItem, Item, Occurrence } from '@/types';
import { WeeklyReview } from './WeeklyReview';

const OVERDUE_LIMIT = 6;
const BILLS_LIMIT = 6;
const GOALS_LIMIT = 4;

type CollapsibleSection = 'overdue' | 'bills' | 'goals';

function isBillUnpaid(occ: Occurrence): occ is Occurrence & { item: BillItem } {
  return (
    occ.item.kind === 'bill' && occ.status !== 'cancelled' && !occ.item.data.payments?.[occ.occKey]
  );
}

function relativeAgeLabel(occKey: string, today: Date): string {
  const parsed = parseLocalDate(occKey);
  if (!parsed) return '';
  const days = calendarDaysBetween(parsed, today);
  if (days <= 0) return 'Today';
  return days === 1 ? 'Yesterday' : `${days}d ago`;
}

function shiftDateString(value: string, deltaDays: number): string {
  const parsed = parseLocalDate(value);
  if (!parsed) return value;
  const moved = formatISODate(addDays(parsed, deltaDays));
  return value.includes('T') ? `${moved}${value.slice(10)}` : moved;
}

async function rescheduleOccurrence(occ: Occurrence, targetKey: string): Promise<void> {
  const from = parseLocalDate(occ.occKey);
  const to = parseLocalDate(targetKey);
  if (!from || !to) return;
  const delta = calendarDaysBetween(from, to);
  if (delta === 0) return;
  const ref = occ.start ?? occ.item.start;
  const nextStart = `${targetKey}${ref?.includes('T') ? ref.slice(10) : ''}`;
  if (occ.item.recurrence) {
    await updateOccurrence(occ.item, occ.occKey, { start: nextStart });
    return;
  }
  await patchItem(
    occ.item.id,
    {
      ...(occ.item.start ? { start: shiftDateString(occ.item.start, delta) } : {}),
      ...(occ.item.end ? { end: shiftDateString(occ.item.end, delta) } : {}),
      ...(occ.item.dueAt ? { dueAt: shiftDateString(occ.item.dueAt, delta) } : {}),
    },
    { silent: true },
  );
}

function MoreControl({
  hidden,
  expanded,
  onToggle,
}: {
  hidden: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (hidden <= 0) return null;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="mt-1 text-xs font-medium text-accent hover:underline"
    >
      {expanded ? 'Show less' : `+${hidden} more`}
    </button>
  );
}

function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
          {title}
          {count !== undefined && <Badge tone="muted">{count}</Badge>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function TodayView() {
  const items = useItems();
  const lists = useLists();
  const allItems = useItems(true);
  const settings = useSetting<AppSettings>('app', DEFAULT_SETTINGS);
  const onboardingDismissedAt = settings.onboardingDismissedAt ?? null;
  const showOnboarding = allItems.length === 0 && onboardingDismissedAt == null;
  const openEditor = useUiStore((s) => s.openEditor);
  const setQuickAddOpen = useUiStore((s) => s.setQuickAddOpen);
  const pushToast = useUiStore((s) => s.pushToast);
  const dismissOnboarding = () =>
    void settingsRepo
      .merge<AppSettings>('app', { onboardingDismissedAt: Date.now() }, DEFAULT_SETTINGS)
      .catch(() => undefined);
  const loadSample = async () => {
    try {
      const count = await loadSampleData();
      await settingsRepo
        .merge<AppSettings>('app', { onboardingDismissedAt: Date.now() }, DEFAULT_SETTINGS)
        .catch(() => undefined);
      pushToast({ message: `Loaded ${count} sample items`, tone: 'success' });
    } catch {
      pushToast({ message: 'Sample data failed to load', tone: 'error' });
    }
  };
  const [expanded, setExpanded] = useState<Record<CollapsibleSection, boolean>>({
    overdue: false,
    bills: false,
    goals: false,
  });
  const toggleSection = (key: CollapsibleSection) =>
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  const [showCompleted, setShowCompleted] = useState(false);
  const [showNotTodayHabits, setShowNotTodayHabits] = useState(false);

  // #131: live local today key.
  const keyDay = useTodayKey();
  const now = parseLocalDate(keyDay) ?? new Date();
  const todayStart = now;
  const todayEnd = endOfDay(now);

  const todays = useOccurrences(items, todayStart, todayEnd);
  const overdueResult = useMemo(
    () => overdueOccurrences(items, formatISODate(todayStart), Number.POSITIVE_INFINITY),
    [items, keyDay],
  );
  const overdue = overdueResult.occurrences;
  const weekAhead = useOccurrences(items, todayStart, addDays(todayEnd, 7));
  const tomorrowStart = addDays(todayStart, 1);
  const tomorrowKey = formatISODate(tomorrowStart);
  const tomorrow = useOccurrences(items, tomorrowStart, addDays(todayEnd, 1)).filter(
    (occ) => occ.item.kind !== 'habit' && occ.status !== 'cancelled',
  );

  const habits = useMemo(
    () => items.filter((i): i is HabitItem => i.kind === 'habit' && !i.archivedAt),
    [items],
  );
  const goals = useMemo(() => items.filter((i) => i.kind === 'goal' && !i.archivedAt), [items]);
  const goalChildren = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const item of items) {
      if (!item.parentId) continue;
      const list = map.get(item.parentId) ?? [];
      list.push(item);
      map.set(item.parentId, list);
    }
    return map;
  }, [items]);

  const unpaidBills = weekAhead.filter(isBillUnpaid);

  const agenda = todays.filter((occ) => occ.item.kind !== 'habit' && occ.status !== 'cancelled');
  const openAgenda = agenda.filter((occ) => occ.status !== 'done');
  const completedAgenda = agenda.filter((occ) => occ.status === 'done');

  const nextUp = selectNextUp(agenda);

  const completedToday = agenda.filter((o) => o.status === 'done').length;
  const todayProgress = agenda.length ? Math.round((completedToday / agenda.length) * 100) : 0;

  const habitRows = habits.map((habit) => {
    const period = habitPeriodProgress(habit, now);
    return {
      habit,
      streak: habitStreak(habit, now),
      doneToday: period.done,
      period,
      scheduledToday: todays.some((o) => o.item.id === habit.id),
      restedToday: habit.recurrence?.exceptions.includes(keyDay) ?? false,
    };
  });
  const dueHabits = habitRows.filter((row) => row.scheduledToday || row.restedToday);
  const notTodayHabits = habitRows.filter((row) => !row.scheduledToday && !row.restedToday);
  const dueTodayCount = dueHabits.filter((row) => row.scheduledToday).length;
  const doneDueToday = dueHabits.filter((row) => row.doneToday).length;

  const reviewTodayKey = formatISODate(todayStart);
  const reviewStats = useMemo(
    () => weeklyReviewStats(items, reviewTodayKey),
    [items, reviewTodayKey],
  );
  const reviewRecent = useMemo(() => recentChanges(items, reviewTodayKey), [items, reviewTodayKey]);

  const renderHabit = ({
    habit,
    streak,
    doneToday,
    scheduledToday,
    restedToday,
    period,
  }: (typeof habitRows)[number]) => {
    const habitName = habit.title || 'habit';
    const isCount = period.target > 1;
    const ringValue = isCount && !restedToday ? (period.count / period.target) * 100 : null;
    const aria = restedToday
      ? `Rested today: ${habitName}`
      : !scheduledToday
        ? `Not scheduled today: ${habitName}`
        : isCount
          ? doneToday
            ? `Reset ${period.count}/${period.target}: ${habitName}`
            : `${habitName}, ${period.count} of ${period.target} done ${habit.data.target.per === 'day' ? 'today' : `this ${habit.data.target.per}`}, tap to increment`
          : doneToday
            ? `Undo ${habitName} for today`
            : `Complete ${habitName} for today`;
    return (
      <div key={habit.id} className="flex items-center gap-3">
        <button
          type="button"
          disabled={!scheduledToday}
          title={restedToday ? 'Rested today' : !scheduledToday ? 'Not scheduled today' : undefined}
          onClick={() => void toggleHabitOccurrence(habit)}
          className={cn(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-accent',
            !doneToday && 'hover:bg-elevated',
            !scheduledToday && 'cursor-not-allowed opacity-50',
          )}
          aria-label={aria}
          aria-pressed={doneToday}
        >
          <ProgressRing
            value={ringValue ?? (doneToday ? 100 : 0)}
            size={40}
            strokeWidth={4}
            tone={doneToday ? 'success' : 'accent'}
            decorative
            label={
              <span className="text-[10px] font-bold">
                {restedToday
                  ? '–'
                  : doneToday
                    ? '✓'
                    : isCount
                      ? `${period.count}/${period.target}`
                      : '0'}
              </span>
            }
          />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-fg">{habit.title}</div>
          <div className="text-xs text-muted">
            {streak.current} {streakUnit(habit.recurrence?.freq)} streak · best {streak.best}
            {isCount ? ` · ${period.count}/${period.target}` : ''}
            {restedToday ? ' · Rested today' : !scheduledToday ? ' · Not scheduled today' : ''}
          </div>
        </div>
        <Button variant="ghost" size="sm" onClick={() => openEditor(habit)}>
          Edit
        </Button>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-fg">Today</h1>
          <p className="text-sm text-muted">{formatDisplayDate(now, 'EEEE, MMMM d, yyyy')}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setQuickAddOpen(true)}>
            <Sparkles size={14} /> Quick add
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => openEditor(createItem({ kind: 'task', start: keyDay }))}
          >
            <Plus size={14} /> New task
          </Button>
        </div>
      </div>

      {showOnboarding && (
        <section aria-label="Get started" className="card p-4">
          <div className="flex items-start justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">Get started</h2>
            <button
              type="button"
              aria-label="Dismiss get started checklist"
              onClick={dismissOnboarding}
              className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-elevated focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X size={16} />
            </button>
          </div>
          <p className="text-sm text-muted">Welcome — a few quick ways to make this space yours:</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <Button
              variant="primary"
              size="lg"
              className="flex-1"
              onClick={() => openEditor(createItem({ kind: 'task', start: keyDay }))}
            >
              <Plus size={16} /> Create first task
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="flex-1"
              onClick={() => setQuickAddOpen(true)}
            >
              <Sparkles size={16} /> Try Quick Add
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="flex-1"
              onClick={() => void loadSample()}
            >
              Load sample data
            </Button>
          </div>
        </section>
      )}

      {nextUp && (
        <div className="flex items-center gap-3 rounded-xl border border-accent/30 bg-accent-soft p-3">
          <span className="text-xs font-semibold uppercase tracking-wide text-accent">
            What's next
          </span>
          <span className="truncate text-sm font-medium text-fg">{nextUp.title}</span>
          {nextUp.start?.includes('T') && (
            <span className="text-xs text-muted">{nextUp.start.slice(11, 16)}</span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {overdue.length > 0 && (
            <Section title="Overdue" count={overdue.length}>
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 dark:border-rose-900 dark:bg-rose-950">
                <TriangleAlert size={16} className="mt-0.5 shrink-0 text-rose-500" />
                <div className="w-full space-y-1.5">
                  {(expanded.overdue ? overdue : overdue.slice(0, OVERDUE_LIMIT)).map((occ) => (
                    <div
                      key={`${occ.item.id}-${occ.occKey}`}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left text-sm text-fg hover:text-accent"
                        onClick={() => openEditor(occ.item, occ.occKey)}
                      >
                        {occ.title}
                      </button>
                      <Badge tone="danger" className="shrink-0">
                        {relativeAgeLabel(occ.occKey, todayStart)}
                      </Badge>
                      <span className="shrink-0 text-xs text-rose-600 dark:text-rose-300">
                        {parseLocalDate(occ.occKey)?.toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                        })}
                      </span>
                      <span className="flex shrink-0 gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-11 min-w-11 px-2"
                          aria-label={`Mark ${occ.title} as done`}
                          onClick={() => void toggleDone(occ.item, occ.occKey)}
                        >
                          Done
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-11 min-w-11 px-2"
                          aria-label={`Reschedule ${occ.title} to today`}
                          onClick={() => void rescheduleOccurrence(occ, formatISODate(todayStart))}
                        >
                          Today
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-11 min-w-11 px-2"
                          aria-label={`Reschedule ${occ.title} to tomorrow`}
                          onClick={() => void rescheduleOccurrence(occ, tomorrowKey)}
                        >
                          Tomorrow
                        </Button>
                      </span>
                    </div>
                  ))}
                  <MoreControl
                    hidden={overdue.length - OVERDUE_LIMIT}
                    expanded={expanded.overdue}
                    onToggle={() => toggleSection('overdue')}
                  />
                </div>
              </div>
            </Section>
          )}

          <Section
            title="Today's agenda"
            count={agenda.length}
            action={
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted">
                  {completedToday}/{agenda.length} done
                </span>
                <ProgressRing
                  value={todayProgress}
                  size={28}
                  strokeWidth={3}
                  ariaLabel={`Today's agenda progress: ${Math.round(todayProgress)}% complete`}
                />
              </div>
            }
          >
            <div className="space-y-2">
              {openAgenda.map((occ) => (
                <ItemCard
                  key={`${occ.item.id}-${occ.occKey}`}
                  item={occ.item}
                  occurrenceKey={occ.occKey}
                  start={occ.start}
                  status={occ.status}
                  showKind
                  onEdit={openEditor}
                />
              ))}
              {completedAgenda.length > 0 && (
                <section className="border-t border-border pt-2">
                  <h2>
                    <button
                      type="button"
                      aria-expanded={showCompleted}
                      onClick={() => setShowCompleted((v) => !v)}
                      className="flex items-center gap-1.5 rounded-md px-1 py-1 text-sm font-medium text-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <ChevronDown
                        size={14}
                        className={cn('transition-transform', showCompleted && 'rotate-180')}
                      />
                      Completed ({completedAgenda.length})
                    </button>
                  </h2>
                  {showCompleted && (
                    <div className="mt-2 space-y-2">
                      {completedAgenda.map((occ) => (
                        <ItemCard
                          key={`${occ.item.id}-${occ.occKey}`}
                          item={occ.item}
                          occurrenceKey={occ.occKey}
                          start={occ.start}
                          status={occ.status}
                          showKind
                          onEdit={openEditor}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}
              {agenda.length === 0 && (
                <EmptyState
                  icon={<CheckCircle2 size={20} />}
                  title="Nothing scheduled today"
                  description="Enjoy the clear runway, or tap New task to add something today."
                  action={
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => openEditor(createItem({ kind: 'task', start: keyDay }))}
                    >
                      <Plus size={14} /> New task
                    </Button>
                  }
                />
              )}
            </div>
          </Section>

          <Section
            title="Tomorrow"
            count={tomorrow.length}
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openEditor(createItem({ kind: 'task', start: tomorrowKey }))}
              >
                <Plus size={12} /> Add
              </Button>
            }
          >
            <div className="space-y-2">
              {tomorrow.map((occ) => (
                <button
                  key={`${occ.item.id}-${occ.occKey}`}
                  type="button"
                  onClick={() => openEditor(occ.item, occ.occKey)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-left hover:bg-elevated"
                >
                  <span className="truncate text-sm text-fg">{occ.title}</span>
                  {occ.start?.includes('T') && (
                    <span className="shrink-0 text-xs text-muted">{occ.start.slice(11, 16)}</span>
                  )}
                </button>
              ))}
              {tomorrow.length === 0 && <p className="text-sm text-muted">Nothing tomorrow</p>}
            </div>
          </Section>

          <WeeklyReview
            stats={reviewStats}
            carryOver={overdue}
            total={overdueResult.total}
            listNames={new Map(lists.map((list) => [list.id, list.name]))}
            recent={reviewRecent}
            now={now.getTime()}
            onOpen={(item, occKey) => openEditor(item, occKey)}
          />
        </div>

        <div className="space-y-4">
          <Section
            title="Habits"
            count={habits.length}
            action={
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted">
                  {doneDueToday}/{dueTodayCount} done today
                </span>
                <Button variant="ghost" size="sm" onClick={() => setQuickAddOpen(true)}>
                  <Plus size={12} /> Add
                </Button>
              </div>
            }
          >
            <div className="space-y-3">
              {dueHabits.map(renderHabit)}
              {notTodayHabits.length > 0 && (
                <div>
                  <button
                    type="button"
                    aria-expanded={showNotTodayHabits}
                    onClick={() => setShowNotTodayHabits((v) => !v)}
                    className="flex items-center gap-1.5 rounded-md px-1 py-1 text-sm font-medium text-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <ChevronDown
                      size={14}
                      className={cn('transition-transform', showNotTodayHabits && 'rotate-180')}
                    />
                    Not scheduled today ({notTodayHabits.length})
                  </button>
                  {showNotTodayHabits && (
                    <div className="mt-2 space-y-3">{notTodayHabits.map(renderHabit)}</div>
                  )}
                </div>
              )}
              {habits.length === 0 && <p className="text-sm text-muted">No habits yet.</p>}
            </div>
          </Section>

          <Section title="Bills due soon" count={unpaidBills.length}>
            <div className="space-y-2">
              {(expanded.bills ? unpaidBills : unpaidBills.slice(0, BILLS_LIMIT)).map((occ) => (
                <button
                  key={`${occ.item.id}-${occ.occKey}`}
                  type="button"
                  onClick={() => openEditor(occ.item, occ.occKey)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-left hover:bg-elevated"
                >
                  <span className="truncate text-sm text-fg">{occ.title}</span>
                  <span className="shrink-0 text-xs text-muted">
                    {formatMoney(occ.item.data.amount, occ.item.data.currency)}
                  </span>
                </button>
              ))}
              {unpaidBills.length === 0 && (
                <p className="text-sm text-muted">No bills due this week.</p>
              )}
              <MoreControl
                hidden={unpaidBills.length - BILLS_LIMIT}
                expanded={expanded.bills}
                onToggle={() => toggleSection('bills')}
              />
            </div>
          </Section>

          <Section title="Goal progress" count={goals.length}>
            <div className="space-y-3">
              {(expanded.goals ? goals : goals.slice(0, GOALS_LIMIT)).map((goal) => {
                const progress = goalProgress(goal, goalChildren.get(goal.id) ?? []);
                return (
                  <button
                    key={goal.id}
                    type="button"
                    onClick={() => openEditor(goal)}
                    className="flex w-full items-center gap-3 text-left"
                  >
                    <ProgressRing value={progress.percent} size={40} strokeWidth={4} decorative />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-fg">{goal.title}</div>
                      <div className="text-xs text-muted">{progress.label}</div>
                    </div>
                  </button>
                );
              })}
              {goals.length === 0 && <p className="text-sm text-muted">No goals yet.</p>}
              <MoreControl
                hidden={goals.length - GOALS_LIMIT}
                expanded={expanded.goals}
                onToggle={() => toggleSection('goals')}
              />
            </div>
          </Section>
        </div>
      </div>

      <div className={cn('text-center text-xs text-muted')}>
        Data stays on this device. Export a backup any time from Settings.
      </div>
    </div>
  );
}
