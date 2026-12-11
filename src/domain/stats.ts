import {
  addDays,
  addMonths,
  dateKeyOf,
  endOfDay,
  formatISODate,
  parseLocalDate,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from '@/lib/date';
import {
  buildOccurrence,
  expandOccurrences,
  occurrencesBeforeKey,
  resolveOccurrenceStatus,
} from './recurrence';
import type { Item, Occurrence } from '@/types';

export interface CompletionStats {
  total: number;
  done: number;
  rate: number;
}

export function completionStats(occurrences: Occurrence[]): CompletionStats {
  const total = occurrences.length;
  const done = occurrences.filter((o) => o.status === 'done').length;
  return { total, done, rate: total === 0 ? 0 : Math.round((done / total) * 100) };
}

export function itemCompletionStats(item: Item, from: Date, to: Date): CompletionStats {
  // Rested days are recurrence exceptions, which expansion drops, so they never
  // enter the denominator (rest == editor skip here; see habitStreak).
  const occurrences = expandOccurrences(item, from, to);
  // Count habits (#70): done when count >= target; partial = count/target credit.
  const target = item.kind === 'habit' ? Math.max(1, Number(item.data?.target?.count) || 1) : 1;
  if (target > 1) {
    const total = occurrences.length;
    const done = occurrences.filter((o) => (o.count ?? 0) >= target).length;
    const credit = occurrences.reduce((sum, o) => sum + Math.min(1, (o.count ?? 0) / target), 0);
    return { total, done, rate: total === 0 ? 0 : Math.round((credit / total) * 100) };
  }
  return completionStats(occurrences);
}

function periodStart(date: Date, per: 'day' | 'week' | 'month', weekStartsOn: 0 | 1): Date {
  if (per === 'day') return startOfDay(date);
  if (per === 'week') return startOfWeek(date, weekStartsOn);
  return startOfMonth(date);
}

function nextPeriod(date: Date, per: 'day' | 'week' | 'month', weekStartsOn: 0 | 1): Date {
  const step = per === 'day' ? 1 : per === 'week' ? 7 : 0;
  return periodStart(step ? addDays(date, step) : addMonths(date, 1), per, weekStartsOn);
}

export interface StreakResult {
  current: number;
  best: number;
  lastAt: string | null;
}

/**
 * Current-period progress for a habit target (#70 Part B): the same period
 * buckets `habitStreak` completes, summed over occurrences visible in them.
 * Day target: today's count. Week/month: occurrences earlier in this period
 * plus today's tap. Pure on the item; views don't re-derive buckets.
 */
export function habitPeriodProgress(
  item: Item,
  today: Date,
  occurrences?: Occurrence[],
): { count: number; target: number; done: boolean } {
  if (item.kind !== 'habit') return { count: 0, target: 1, done: false };
  const target = Math.max(1, Math.floor(Number(item.data?.target?.count) || 1));
  const per = item.data?.target?.per ?? 'day';
  const weekStartsOn = item.recurrence?.weekStartsOn ?? 1;
  const from = periodStart(today, per, weekStartsOn);
  const occs = occurrences ?? expandOccurrences(item, from, endOfDay(today));
  const count = occs.reduce(
    (sum, o) =>
      sum +
      (o.occKey >= formatISODate(from) && o.occKey <= formatISODate(today) ? (o.count ?? 0) : 0),
    0,
  );
  return { count, target, done: count >= target };
}

/** Compute habit streaks from stored occurrence state. */
export function habitStreak(item: Item, today = new Date()): StreakResult {
  if (item.kind !== 'habit') return { current: 0, best: 0, lastAt: null };
  const target = item.data?.target ?? { count: 1, per: 'day' as const };
  const targetCount = Math.max(1, Number(target.count) || 1);
  const per = target.per ?? 'day';
  const weekStartsOn = item.recurrence?.weekStartsOn ?? 1;

  const parsedStart = item.start ? parseLocalDate(item.start) : null;
  const earliest = parsedStart ?? addMonths(today, -12);
  const occurrences = expandOccurrences(item, addDays(earliest, -7), today);
  const doneByPeriod = new Map<string, number>();
  let lastAt: string | null = null;

  for (const occ of occurrences) {
    const delta = Math.max(0, Math.floor(occ.count ?? (occ.status === 'done' ? 1 : 0)));
    if (delta <= 0) continue;
    const key = formatISODate(periodStart(occ.date, per, weekStartsOn));
    doneByPeriod.set(key, (doneByPeriod.get(key) ?? 0) + delta);
  }
  for (const occ of occurrences) {
    if ((occ.count ?? 0) <= 0) continue;
    const key = formatISODate(periodStart(occ.date, per, weekStartsOn));
    if ((doneByPeriod.get(key) ?? 0) >= targetCount && (!lastAt || occ.occKey > lastAt))
      lastAt = occ.occKey;
  }

  // Rest and editor skip share storage: occKeys in `recurrence.exceptions`
  // (no separate rest marker), so both freeze a habit streak identically —
  // the Habits rest action is just the habit-specific entry point. A period
  // freezes only when every scheduled occurrence in it is excepted.
  const restedPeriods = new Set<string>();
  const exceptions = item.recurrence?.exceptions ?? [];
  if (exceptions.length && item.recurrence) {
    const excepted = new Set(exceptions);
    const scheduledByPeriod = new Map<string, { total: number; rested: number }>();
    const scheduled = expandOccurrences(
      { ...item, recurrence: { ...item.recurrence, exceptions: [] } },
      addDays(earliest, -7),
      today,
    );
    for (const occ of scheduled) {
      const key = formatISODate(periodStart(occ.date, per, weekStartsOn));
      const entry = scheduledByPeriod.get(key) ?? { total: 0, rested: 0 };
      entry.total++;
      if (excepted.has(occ.occKey)) entry.rested++;
      scheduledByPeriod.set(key, entry);
    }
    for (const [key, entry] of scheduledByPeriod) {
      if (entry.total > 0 && entry.rested === entry.total) restedPeriods.add(key);
    }
  }
  const rested = (key: string) => restedPeriods.has(key);

  const complete = (key: string) => (doneByPeriod.get(key) ?? 0) >= targetCount;

  // Current streak: walk backwards from the current period. An incomplete
  // current period does not break the chain (the day is not over yet).
  let current = 0;
  let cursor = periodStart(today, per, weekStartsOn);
  let isCurrentPeriod = true;
  for (let i = 0; i < 400; i++) {
    const key = formatISODate(cursor);
    if (complete(key)) {
      current++;
    } else if (rested(key)) {
      // Fully rested period: frozen — neither incremented nor broken.
    } else if (isCurrentPeriod) {
      // allow grace for the in-progress period
    } else {
      break;
    }
    isCurrentPeriod = false;
    const prev = periodStart(addDays(cursor, -1), per, weekStartsOn);
    if (prev.getTime() >= cursor.getTime()) break;
    cursor = prev;
  }

  // Best streak: scan every consecutive period between the earliest and latest
  // tracked period, so fully-missed periods reset the run.
  const keys = [...doneByPeriod.keys()].sort();
  let best = 0;
  let run = 0;
  if (keys.length > 0) {
    const end = parseLocalDate(keys[keys.length - 1]);
    const first = parseLocalDate(keys[0]);
    if (end && first) {
      let cursor = first;
      for (let guard = 0; cursor.getTime() <= end.getTime() && guard < 40000; guard++) {
        if (complete(formatISODate(cursor))) {
          run++;
          if (run > best) best = run;
        } else if (rested(formatISODate(cursor))) {
          // Frozen run across a fully rested period: keep, don't grow.
        } else {
          run = 0;
        }
        const next = nextPeriod(cursor, per, weekStartsOn);
        if (next.getTime() <= cursor.getTime()) break;
        cursor = next;
      }
    }
  }
  best = Math.max(best, current);

  return { current, best, lastAt };
}

export interface GoalProgress {
  current: number;
  target: number;
  percent: number;
  label: string;
}

export function goalProgress(goal: Item, children: Item[] = []): GoalProgress {
  if (goal.kind !== 'goal') {
    return { current: 0, target: 1, percent: 0, label: '0%' };
  }
  const metric = goal.data?.metric ?? { type: 'binary' as const };
  let current = metric.current ?? 0;
  let target = metric.target ?? 1;

  if (metric.type === 'checklist') {
    const active = children.filter((c) => c.status !== 'cancelled' && !c.archivedAt);
    target = active.length || 1;
    current = active.filter((c) => c.status === 'done' || c.completedAt).length;
  } else if (metric.type === 'binary') {
    target = 1;
    current = goal.status === 'done' || goal.completedAt ? 1 : (metric.current ?? 0);
  }

  const percent = target === 0 ? 0 : Math.min(100, Math.round((current / target) * 100));
  const unit = metric.unit ? ` ${metric.unit}` : '';
  return { current, target, percent, label: `${current}/${target}${unit}` };
}

/** Consecutive days with at least one completed item, ending today. */
export function activeDayStreak(items: Item[], today = new Date()): number {
  const doneDays = new Set<string>();
  for (const item of items) {
    if (item.completedAt) doneDays.add(formatISODate(new Date(item.completedAt)));
    for (const [key, state] of Object.entries(item.occurrences)) {
      if (state.status === 'done') doneDays.add(key);
    }
  }
  let streak = 0;
  let cursor = startOfDay(today);
  while (streak < 1000 && doneDays.has(formatISODate(cursor))) {
    streak++;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

/** Overall completion rate across every occurrence in a window. */
export function overallCompletion(items: Item[], from: Date, to: Date): CompletionStats {
  const all = items.flatMap((item) => expandOccurrences(item, from, to));
  return completionStats(all);
}

export interface BillCurrencyStat {
  currency: string;
  due: number;
  paid: number;
  pct: number;
}
export interface WeeklyReviewStats {
  thisWeek: CompletionStats;
  lastWeek: CompletionStats;
  delta: number;
  streak: number;
  bills: BillCurrencyStat[];
  habitAdherence: { due: number; done: number; pct: number };
}

/** This vs last rolling 7 days (today inclusive); cancelled occurrences excluded everywhere. */
export function weeklyReviewStats(items: Item[], todayKey: string): WeeklyReviewStats {
  const today = parseLocalDate(todayKey) ?? startOfDay(new Date());
  const thisFrom = addDays(today, -6);
  const lastFrom = addDays(today, -13);
  const lastTo = addDays(today, -7);
  const all = items.flatMap((i) => expandOccurrences(i, lastFrom, today));
  const inRange = (o: Occurrence, from: Date, to: Date) => {
    if (o.status === 'cancelled') return false;
    const day = o.start ? formatISODate(parseLocalDate(o.start) ?? o.date) : formatISODate(o.date);
    return day >= formatISODate(from) && day <= formatISODate(to);
  };
  const stat = (from: Date, to: Date) => completionStats(all.filter((o) => inRange(o, from, to)));
  const thisWeek = stat(thisFrom, today);
  const lastWeek = stat(lastFrom, lastTo);
  const bills = new Map<string, { due: number; paid: number }>();
  const habitOcc = all.filter((o) => inRange(o, thisFrom, today) && o.item.kind === 'habit');
  for (const o of all.filter(
    (x): x is Occurrence & { item: Extract<Item, { kind: 'bill' }> } =>
      inRange(x, thisFrom, today) && x.item.kind === 'bill',
  )) {
    const currency = (o.item.data?.currency || 'USD').trim().toUpperCase();
    const entry = bills.get(currency) ?? { due: 0, paid: 0 };
    entry.due++;
    if (o.item.data?.payments?.[o.occKey]) entry.paid++;
    bills.set(currency, entry);
  }
  const habit = completionStats(habitOcc);
  return {
    thisWeek,
    lastWeek,
    delta: thisWeek.rate - lastWeek.rate,
    streak: activeDayStreak(items, today),
    bills: [...bills]
      .map(([currency, v]) => ({
        currency,
        ...v,
        pct: v.due ? Math.round((v.paid / v.due) * 100) : 0,
      }))
      .sort((a, b) => a.currency.localeCompare(b.currency)),
    habitAdherence: { due: habit.total, done: habit.done, pct: habit.rate },
  };
}

export interface RecentChange {
  item: Item;
  entry: { field: string; newValue: string; timestamp: number };
  label: string;
}

const HISTORY_LABELS: Record<string, string> = {
  status: 'Status changed',
  'completed at': 'Completed',
  title: 'Title changed',
  'due at': 'Due date changed',
  start: 'Start changed',
  end: 'End changed',
  notes: 'Notes changed',
  tags: 'Tags changed',
  'list id': 'List changed',
  urgency: 'Priority changed',
  importance: 'Priority changed',
};

/** Humanize a history field (`Completed At`, `Status`, …) into a short verb phrase. */
export function humanizeHistoryField(field: string, newValue: string): string {
  const key = field.trim().toLowerCase();
  if (key === 'status')
    return newValue.trim().toLowerCase() === 'done' ? 'Completed' : 'Status changed';
  if (key === 'completed at') return newValue && newValue !== 'null' ? 'Completed' : 'Reopened';
  return HISTORY_LABELS[key] ?? (field.trim() ? `${field.trim()} changed` : 'Updated');
}

/** Newest `limit` history entries across items within the last `windowDays` (local days). */
export function recentChanges(items: Item[], todayKey: string, limit = 8): RecentChange[] {
  const today = parseLocalDate(todayKey) ?? startOfDay(new Date());
  const fromMs = addDays(today, -6).getTime();
  const toMs = addDays(today, 1).getTime();
  return items
    .flatMap((item) =>
      (item.history ?? [])
        .filter((e) => e.timestamp >= fromMs && e.timestamp < toMs)
        .map((e) => ({ item, entry: e, label: humanizeHistoryField(e.field, e.newValue) })),
    )
    .sort((a, b) => b.entry.timestamp - a.entry.timestamp)
    .slice(0, Math.max(0, limit));
}

export interface CarryOverGroup {
  kind: string;
  listId: string | null;
  listName: string;
  count: number;
  item: Item;
  occKey: string;
}

/** Days materialized per item; anything older contributes only to the total. */
export const OVERDUE_RECENT_WINDOW_DAYS = 45;

export interface OverdueResult {
  /** Newest-first occurrences to render, at most `limit` (or all when `limit` is 0-unbounded via Infinity). */
  occurrences: Occurrence[];
  /** True number of overdue occurrences at any age. */
  total: number;
  /** Whether `total` exceeds the materialized rows (only with a finite cap). */
  capped: boolean;
}

function isOverdueStatus(status: string): boolean {
  return status === 'todo' || status === 'doing';
}

function countOverdueBefore(item: Item, boundaryKey: string): number {
  const rule = item.recurrence;
  if (!rule) {
    const startKey = item.start ?? item.dueAt;
    if (!startKey || startKey >= boundaryKey) return 0;
    return isOverdueStatus(resolveOccurrenceStatus(item, startKey).status) ? 1 : 0;
  }
  let count = occurrencesBeforeKey(item, rule, boundaryKey);
  for (const exc of rule.exceptions ?? []) {
    if (exc < boundaryKey) count--;
  }
  for (const [key, state] of Object.entries(item.occurrences ?? {})) {
    if (key >= boundaryKey) continue;
    if (isOverdueStatus(state.status)) count--;
    else count++;
  }
  if (item.kind === 'bill' && item.data?.payments) {
    for (const key of Object.keys(item.data.payments)) {
      if (key >= boundaryKey) continue;
      // Only payment-only keys adjust: a key with its own state was already
      // counted by the state loop above.
      if (item.occurrences?.[key]) continue;
      count--;
    }
  }
  for (const [key, override] of Object.entries(rule.overrides ?? {})) {
    if (key >= boundaryKey) continue;
    const effKey = override?.start ? dateKeyOf(override.start) : key;
    if (effKey && effKey >= boundaryKey) count--;
  }
  return Math.max(0, count);
}

/**
 * Overdue occurrences for `items` (non-habit, non-archived), newest first.
 * There is no lower bound: anything before `todayKey` is overdue, however
 * old. Occurrences are materialized only from the recent window (expanded
 * cheaply by the #108/#109 jumps); older ages are tallied arithmetically,
 * so the cost is O(window length), never O(series age), and the returned
 * rows are capped at `limit` while `total` stays exact. Today’s Overdue
 * section and the Weekly Review carry-over groups both read this result,
 * so they always agree on the same set.
 */
export function overdueOccurrences(items: Item[], todayKey: string, limit: number): OverdueResult {
  const today = parseLocalDate(todayKey);
  if (!today) return { occurrences: [], total: 0, capped: false };
  const windowStart = addDays(today, -OVERDUE_RECENT_WINDOW_DAYS);
  const windowStartKey = formatISODate(windowStart);
  const windowEnd = addDays(today, -1);
  const wanted = Number.isFinite(limit) ? Math.max(0, limit) : Number.POSITIVE_INFINITY;
  const occurrences: Occurrence[] = [];
  let total = 0;

  for (const item of items) {
    if (item.kind === 'habit' || item.archivedAt) continue;
    const inWindow = expandOccurrences(item, windowStart, windowEnd).filter((occ) =>
      isOverdueStatus(occ.status),
    );
    total += inWindow.length;
    if (occurrences.length < wanted)
      occurrences.push(...inWindow.slice(0, wanted - occurrences.length));
    total += countOverdueBefore(item, windowStartKey);
    if (!item.recurrence && occurrences.length < wanted) {
      const startKey = item.start ?? item.dueAt;
      const parsed = startKey ? parseLocalDate(startKey) : null;
      if (startKey && parsed && startKey < windowStartKey) {
        const occ = buildOccurrence(item, parsed);
        const already = occurrences.some(
          (o) => o.item.id === occ.item.id && o.occKey === occ.occKey,
        );
        if (isOverdueStatus(occ.status) && !already) occurrences.push(occ);
      }
    }
  }

  occurrences.sort(
    (a, b) =>
      (b.start ?? b.occKey).localeCompare(a.start ?? a.occKey) || b.occKey.localeCompare(a.occKey),
  );
  const capped = Number.isFinite(wanted) && total > occurrences.length;
  return { occurrences, total, capped };
}

/** Overdue occurrences grouped by kind + list, newest group first by count desc. */
export function carryOverGroups(
  overdue: Occurrence[],
  listNames: Map<string, string>,
): CarryOverGroup[] {
  const groups = new Map<string, CarryOverGroup & { firstSeen: number }>();
  overdue.forEach((occ, index) => {
    const key = `${occ.item.kind}|${occ.item.listId ?? ''}`;
    const existing = groups.get(key);
    if (existing) existing.count++;
    else
      groups.set(key, {
        kind: occ.item.kind,
        listId: occ.item.listId,
        listName: occ.item.listId ? (listNames.get(occ.item.listId) ?? 'List') : 'No list',
        count: 1,
        item: occ.item,
        occKey: occ.occKey,
        firstSeen: index,
      });
  });
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || a.firstSeen - b.firstSeen)
    .map(({ firstSeen: _drop, ...group }) => group);
}
