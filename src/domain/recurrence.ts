import { addDays, addMonths, differenceInCalendarDays } from 'date-fns';
import type {
  Item,
  Occurrence,
  OccurrenceOverride,
  OccurrenceState,
  OccurrenceStatus,
  RecurrenceRule,
} from '@/types';
import {
  calendarDaysBetween,
  clampDayOfMonth,
  dateKeyOf,
  endOfDay,
  formatISODate,
  formatISODateTime,
  hasTimeComponent,
  parseLocalDate,
  startOfDay,
  startOfWeek,
  toOccKey,
} from '@/lib/date';

const MAX_ITERATIONS = 200_000;

function seriesStartOf(item: Item): Date | null {
  return parseLocalDate(item.start ?? item.dueAt);
}

function timeOfDayOf(item: Item): string | null {
  const raw = item.start ?? item.dueAt;
  return hasTimeComponent(raw) ? (raw as string).slice(11, 16) : null;
}

function dateTimesInOrder(dates: Date[]): Date[] {
  return dates.filter((d) => !Number.isNaN(d.getTime())).sort((a, b) => a.getTime() - b.getTime());
}

function intervalOf(rule: RecurrenceRule): number {
  return Math.max(1, Math.floor(rule.interval || 1));
}

/**
 * Interval steps from `base` to the first daily candidate at/after `target` (0 when
 * `target` is not after `base`). This is both that candidate's index in the walked
 * series and the tally of candidates strictly before `target`, so a caller can jump
 * the cursor while keeping `count` exact: skipped candidates still consume their
 * slots, exceptions included, exactly as the walk tallied them.
 */
function dailyStepsTo(base: Date, interval: number, target: Date): number {
  const days = differenceInCalendarDays(target, base);
  return days <= 0 ? 0 : Math.ceil(days / interval);
}

/** Weekly jump (109-A): mirror of `dailyStepsTo` in interval-weeks anchored at the series week;
 * `tally` = emitted candidates strictly before `target`, partial first week included. */
function weeklyWeekdaysOf(rule: RecurrenceRule, seriesStart: Date): number[] {
  return (rule.byWeekday && rule.byWeekday.length ? [...rule.byWeekday] : [seriesStart.getDay()])
    .map((d) => ((d % 7) + 7) % 7)
    .sort((a, b) => a - b);
}

function weeklyJump(
  rule: RecurrenceRule,
  seriesStart: Date,
  target: Date,
): { weekStart: Date; steps: number; tally: number } {
  const interval = intervalOf(rule);
  const base = startOfDay(seriesStart);
  const weekStartsOn = rule.weekStartsOn ?? 1;
  const weekdays = weeklyWeekdaysOf(rule, seriesStart);
  const anchorWeek = startOfWeek(base, weekStartsOn);
  const targetWeek = startOfWeek(startOfDay(target), weekStartsOn);
  const weekDiff = Math.floor(calendarDaysBetween(anchorWeek, targetWeek) / 7);
  const steps = weekDiff <= 0 ? 0 : Math.ceil(weekDiff / interval);
  const jumpWeek = addDays(anchorWeek, steps * 7 * interval);
  // Tally the candidates the walk emitted strictly before `target`, arithmetically:
  // anchor-week candidates at/after `base` (the partial first week may emit fewer),
  // one per weekday for each whole interval-week strictly between anchor and jump week,
  // plus jump-week candidates before `target`. When `steps === 0` the jump week IS the
  // anchor week, so its pre-target candidates are counted once, not twice.
  let tally = 0;
  const targetDay = startOfDay(target);
  for (const wd of weekdays) {
    const offset = (wd - weekStartsOn + 7) % 7;
    const inAnchor = addDays(anchorWeek, offset);
    if (inAnchor.getTime() >= base.getTime() && inAnchor.getTime() < targetDay.getTime())
      tally += 1;
    if (steps > 0) {
      tally += steps - 1;
      const inJump = addDays(jumpWeek, offset);
      if (inJump.getTime() < targetDay.getTime()) tally += 1;
    }
  }
  // `weekdays` is sorted but not deduped, exactly as the generator produces it: a duplicated
  // weekday yields duplicate-dated candidates in the old walk and tallies the same way here.
  return { weekStart: jumpWeek, steps, tally };
}

/** Days in a month by pure arithmetic — the tally path below constructs no Dates. */
function daysInMonthCalc(y: number, m0: number): number {
  if (m0 === 1) return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28;
  return [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m0];
}
const clampMd = (y: number, m0: number, md: number) =>
  md === -1 ? daysInMonthCalc(y, m0) : Math.min(md, daysInMonthCalc(y, m0));
function monthlyMonthDaysOf(rule: RecurrenceRule, s: Date): number[] {
  return (rule.byMonthDay?.length ? [...rule.byMonthDay] : [s.getDate()])
    .map((d) => (d === -1 ? -1 : Math.min(31, Math.max(1, d))))
    .sort((a, b) => (a === -1 ? 32 : a) - (b === -1 ? 32 : b));
}
function yearlyMonthsOf(rule: RecurrenceRule, s: Date): number[] {
  return (rule.byMonth?.length ? [...rule.byMonth] : [s.getMonth() + 1])
    .map((m) => Math.min(12, Math.max(1, m)))
    .sort((a, b) => a - b);
}

/** Monthly jump (109-B), mirror of `weeklyJump`: closed-form O(|byMonthDay|) — clamping never skips a month, so skipped months contribute `steps - 1` per entry; only anchor/jump months are evaluated (anchor candidates before DTSTART don't exist). */
function monthlyJump(rule: RecurrenceRule, s: Date, t: Date) {
  const interval = intervalOf(rule);
  const bi = s.getFullYear() * 12 + s.getMonth();
  const ti = t.getFullYear() * 12 + t.getMonth();
  const td = t.getDate();
  const steps = ti - bi <= 0 ? 0 : Math.ceil((ti - bi) / interval);
  const ji = bi + steps * interval;
  const jy = Math.floor(ji / 12);
  const jm = ji % 12;
  let tally = 0;
  for (const md of monthlyMonthDaysOf(rule, s)) {
    const anchor = clampMd(s.getFullYear(), s.getMonth(), md);
    if (steps === 0) {
      if (anchor >= s.getDate() && bi === ti && anchor < td) tally += 1;
    } else {
      if (anchor >= s.getDate()) tally += 1;
      tally += steps - 1;
      if (ji < ti || (ji === ti && clampMd(jy, jm, md) < td)) tally += 1;
    }
  }
  return { cursor: new Date(jy, jm, 1), steps, tally };
}

/** Yearly jump (109-B): same closed form per (month, day) pair; Feb 29 clamps to Feb 28 in non-leap years, exactly like the generator. */
function yearlyJump(rule: RecurrenceRule, s: Date, t: Date) {
  const interval = intervalOf(rule);
  const by = s.getFullYear();
  const bm = s.getMonth();
  const bd = s.getDate();
  const ty = t.getFullYear();
  const tm = t.getMonth();
  const steps = ty - by <= 0 ? 0 : Math.ceil((ty - by) / interval);
  const jumpYear = by + steps * interval;
  const before = (y: number, m0: number, day: number) =>
    y < ty || (y === ty && (m0 < tm || (m0 === tm && day < t.getDate())));
  let tally = 0;
  for (const m of yearlyMonthsOf(rule, s)) {
    const m0 = m - 1;
    for (const md of monthlyMonthDaysOf(rule, s)) {
      const anchor = clampMd(by, m0, md);
      const geBase = m0 > bm || (m0 === bm && anchor >= bd);
      if (steps === 0) {
        if (geBase && before(by, m0, anchor)) tally += 1;
      } else {
        if (geBase) tally += 1;
        tally += steps - 1;
        if (before(jumpYear, m0, clampMd(jumpYear, m0, md))) tally += 1;
      }
    }
  }
  return { cursor: new Date(jumpYear, 0, 1), steps, tally };
}
const jumpTally = (rule: RecurrenceRule, s: Date, t: Date) =>
  rule.freq === 'monthly' ? monthlyJump(rule, s, t).tally : yearlyJump(rule, s, t).tally;

/**
 * Lazily yield the canonical (unfiltered) occurrence dates for a rule.
 * Consumers break as soon as they pass their window, so the guard is only a
 * safety net against malformed rules. A daily rule with `fromDay` jumps
 * straight to the first candidate at/after it (same interval phase) instead
 * of iterating there from the series start.
 */
function* candidateDates(rule: RecurrenceRule, seriesStart: Date, fromDay?: Date): Generator<Date> {
  const interval = intervalOf(rule);
  const base = startOfDay(seriesStart);
  let guard = 0;

  if (rule.freq === 'daily') {
    const steps = fromDay ? dailyStepsTo(base, interval, startOfDay(fromDay)) : 0;
    let cursor = addDays(base, steps * interval);
    while (guard++ < MAX_ITERATIONS) {
      yield cursor;
      cursor = addDays(cursor, interval);
    }
    return;
  }

  if (rule.freq === 'weekly') {
    const weekStartsOn = rule.weekStartsOn ?? 1;
    const weekdays = weeklyWeekdaysOf(rule, seriesStart);
    let weekStart = fromDay
      ? weeklyJump(rule, seriesStart, fromDay).weekStart
      : startOfWeek(base, weekStartsOn);
    while (guard++ < MAX_ITERATIONS) {
      const dates: Date[] = [];
      for (const wd of weekdays) {
        const offset = (wd - weekStartsOn + 7) % 7;
        const candidate = addDays(weekStart, offset);
        if (candidate.getTime() >= base.getTime()) dates.push(candidate);
      }
      for (const d of dateTimesInOrder(dates)) yield d;
      weekStart = addDays(weekStart, 7 * interval);
    }
    return;
  }

  if (rule.freq === 'monthly') {
    const monthDays = monthlyMonthDaysOf(rule, seriesStart);
    let cursor = fromDay
      ? monthlyJump(rule, seriesStart, fromDay).cursor
      : new Date(seriesStart.getFullYear(), seriesStart.getMonth(), 1);
    while (guard++ < MAX_ITERATIONS) {
      const dates: Date[] = [];
      for (const md of monthDays) {
        const day = clampDayOfMonth(cursor.getFullYear(), cursor.getMonth(), md);
        const candidate = new Date(cursor.getFullYear(), cursor.getMonth(), day);
        if (candidate.getTime() >= base.getTime()) dates.push(candidate);
      }
      for (const d of dateTimesInOrder(dates)) yield d;
      cursor = addMonths(cursor, interval);
    }
    return;
  }

  // yearly — only for an explicit `yearly` freq; an unknown value must not fall through here.
  if (rule.freq !== 'yearly') return;
  const months = yearlyMonthsOf(rule, seriesStart);
  const monthDays = monthlyMonthDaysOf(rule, seriesStart);
  let year = fromDay
    ? yearlyJump(rule, seriesStart, fromDay).cursor.getFullYear()
    : seriesStart.getFullYear();
  while (guard++ < MAX_ITERATIONS) {
    const dates: Date[] = [];
    for (const m of months) {
      for (const md of monthDays) {
        const day = clampDayOfMonth(year, m - 1, md);
        const candidate = new Date(year, m - 1, day);
        if (candidate.getTime() >= base.getTime()) dates.push(candidate);
      }
    }
    for (const d of dateTimesInOrder(dates)) yield d;
    year += interval;
  }
}

/**
 * Wall-clock length of the series in minutes: the clock distance from start to end plus any
 * whole calendar days between them. Using wall-clock minutes rather than real elapsed time
 * keeps the series' clock length stable across a DST transition. A date-only endpoint counts
 * as midnight, so an inconsistent series matches the previous real-elapsed behaviour outside
 * DST. Returns null for a non-forward range, matching the old fallback of substituting the start.
 */
function wallClockLengthMinutes(item: Item): number | null {
  const start = parseLocalDate(item.start);
  const end = parseLocalDate(item.end);
  if (!start || !end) return null;
  const clockMinutes = (value: string): number => {
    const [h, m] = value.slice(11, 16).split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  const minutes =
    differenceInCalendarDays(end, start) * 1440 +
    (clockMinutes(item.end as string) - clockMinutes(item.start as string));
  return minutes > 0 ? minutes : null;
}

function occurrenceStart(item: Item, date: Date, overrideStart?: string): string {
  if (overrideStart) return overrideStart;
  const time = timeOfDayOf(item);
  if (item.allDay || !time) return formatISODate(date);
  return formatISODateTime(
    new Date(date.getFullYear(), date.getMonth(), date.getDate(), ...timeToParts(time)),
  );
}

function timeToParts(time: string): [number, number] {
  const [h, m] = time.split(':').map(Number);
  return [h || 0, m || 0];
}

/** Whether an override end can stand as the end of an occurrence that starts at `startStr`. */
function endFollowsStart(endStr: string, startStr: string, allDay: boolean): boolean {
  const end = parseLocalDate(endStr);
  const start = parseLocalDate(startStr);
  if (!end || !start) return false;
  if (allDay || !hasTimeComponent(startStr)) return end.getTime() >= start.getTime();
  if (!hasTimeComponent(endStr)) return false;
  return end.getTime() >= start.getTime();
}

/**
 * End derived from the *resolved* start, never from the canonical series day: an occurrence
 * moved to another day, or switched between all-day and timed, would otherwise inherit the
 * series' own end and end up before its own start.
 */
function deriveOccurrenceEnd(item: Item, startStr: string, allDay: boolean): string | null {
  if (!item.end) return null;
  const start = parseLocalDate(startStr);
  if (!start) return null;
  if (allDay || !hasTimeComponent(startStr)) return formatISODate(start);
  const minutes = wallClockLengthMinutes(item);
  if (!minutes) return startStr;
  return formatISODateTime(
    new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate(),
      start.getHours(),
      start.getMinutes() + minutes,
    ),
  );
}

/** Original occurrence start for an occKey: the series time-of-day on that day. */
export function occurrenceStartForKey(item: Item, occKey: string): string {
  const day = parseLocalDate(occKey);
  if (!day) return occKey;
  const start = parseLocalDate(item.start);
  if (!start || item.allDay || !hasTimeComponent(item.start)) return formatISODate(day);
  return formatISODateTime(
    new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate(),
      start.getHours(),
      start.getMinutes(),
    ),
  );
}

function occurrenceEnd(
  item: Item,
  startStr: string,
  allDay: boolean,
  overrideEnd?: string | null,
): string | null {
  if (overrideEnd === undefined) return deriveOccurrenceEnd(item, startStr, allDay);
  if (overrideEnd === null) return null;
  return endFollowsStart(overrideEnd, startStr, allDay)
    ? overrideEnd
    : deriveOccurrenceEnd(item, startStr, allDay);
}

export interface ResolvedOccurrenceStatus {
  status: OccurrenceStatus;
  completedAt: number | null;
  isOverride: boolean;
  count: number;
}

function habitTargetCount(item: Item): number {
  if (item.kind !== 'habit') return 1;
  const raw = Number(item.data?.target?.count);
  return Number.isFinite(raw) && raw > 0 ? Math.max(1, Math.floor(raw)) : 1;
}

const finiteCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : undefined;

/** Stored count, else 1/0 from binary done (legacy rows). */
export function occurrenceCount(item: Item, occKey: string): number {
  const state = item.occurrences[occKey];
  const stored = finiteCount(state?.count);
  if (stored !== undefined || state) return stored ?? (state.status === 'done' ? 1 : 0);
  return resolveOccurrenceStatus(item, occKey).status === 'done' ? 1 : 0;
}

/**
 * `item.occurrences` is the single store for an occurrence's status, so the card checkbox
 * (`toggleDone`), the resolved status and the persisted state cannot disagree. Builds before
 * this rule kept a `status` on the override; that value is honoured only while the occurrence
 * has no state of its own, and every status write erases it (`setStatus`).
 */
export function resolveOccurrenceStatus(item: Item, occKey: string): ResolvedOccurrenceStatus {
  const override = item.recurrence?.overrides?.[occKey];
  const isOverride = override !== undefined;
  const state = item.occurrences[occKey];
  // Count habits (#70/bills precedent): done exactly when count >= target.
  const habitCount = item.kind === 'habit' ? finiteCount(state?.count) : undefined;
  if (habitCount !== undefined) {
    const count = habitCount;
    if (state?.status === 'cancelled')
      return { status: 'cancelled', completedAt: state.completedAt, isOverride, count };
    const done = count >= habitTargetCount(item);
    return {
      status: done ? 'done' : 'todo',
      completedAt: done ? (state?.completedAt ?? null) : null,
      isOverride,
      count,
    };
  }
  // A recorded bill payment is the paid state BillsView shows; read it as done on every
  // card even for rows paid before payments and occurrence state were kept in sync.
  const payment = item.kind === 'bill' ? item.data?.payments?.[occKey] : undefined;
  if (payment && state?.status !== 'cancelled') {
    return {
      status: 'done',
      completedAt: state?.completedAt ?? payment.paidAt ?? null,
      isOverride,
      count: 1,
    };
  }
  if (state)
    return {
      status: state.status,
      completedAt: state.completedAt,
      isOverride,
      count: state.status === 'done' ? 1 : 0,
    };
  if (!item.recurrence) {
    const count = item.status === 'done' ? 1 : 0;
    return { status: item.status, completedAt: item.completedAt, isOverride, count };
  }
  if (override?.status)
    return {
      status: override.status,
      completedAt: null,
      isOverride,
      count: override.status === 'done' ? 1 : 0,
    };
  if (item.status === 'cancelled')
    return { status: 'cancelled', completedAt: null, isOverride, count: 0 };
  return { status: 'todo', completedAt: null, isOverride, count: 0 };
}

/** Effective title of one occurrence: its retitle override when present, else the series title. */
export function resolveOccurrenceTitle(item: Item, occKey: string): string {
  return item.recurrence?.overrides?.[occKey]?.title ?? item.title;
}

export function buildOccurrence(item: Item, date: Date): Occurrence {
  const rule = item.recurrence;
  const occKey = toOccKey(date);
  const override: OccurrenceOverride | undefined = rule?.overrides?.[occKey];
  const start = occurrenceStart(item, date, override?.start);
  const allDay = override?.allDay ?? (item.allDay || !hasTimeComponent(start));
  const end = occurrenceEnd(item, start, allDay, override?.end);
  const { status, completedAt, isOverride, count } = resolveOccurrenceStatus(item, occKey);
  return {
    item,
    occKey,
    date: startOfDay(date),
    title: resolveOccurrenceTitle(item, occKey),
    start,
    end,
    allDay,
    status,
    completedAt,
    count,
    isOverride,
  };
}

/**
 * Expand an item into its occurrences within `[from, to]` (inclusive).
 * Pure and deterministic; never mutates the item.
 */
export function expandOccurrences(item: Item, from: Date, to: Date): Occurrence[] {
  const rule = item.recurrence;
  const fromDay = startOfDay(from);
  const toDay = endOfDay(to);

  if (!rule) {
    const seriesStart = seriesStartOf(item);
    if (!seriesStart) return [];
    const day = startOfDay(seriesStart);
    if (day < fromDay || day > toDay) return [];
    return [buildOccurrence(item, seriesStart)];
  }

  const seriesStart = seriesStartOf(item);
  if (!seriesStart) return [];

  const untilBound = rule.until ? parseLocalDate(rule.until) : null;
  const untilDay = untilBound ? endOfDay(untilBound) : null;
  const results: Occurrence[] = [];
  let generated = 0;

  // An override start decides window membership, so a candidate day after `to` can
  // still land inside the window when moved earlier. Scan reaches the latest such
  // candidate; past it candidate days only grow and none can re-enter the window.
  let scanBound = toDay;
  // A pre-window candidate moved into the window must still be visited, so the daily
  // jump starts no later than the earliest such candidate.
  let jumpFromDay = fromDay;
  for (const [key, override] of Object.entries(rule.overrides ?? {})) {
    if (!override?.start) continue;
    const effKey = dateKeyOf(override.start);
    const eff = effKey ? parseLocalDate(effKey) : null;
    const cand = parseLocalDate(key);
    if (!eff || !cand) continue;
    const effDay = startOfDay(eff);
    if (effDay < fromDay || effDay > toDay) continue;
    const candDay = startOfDay(cand);
    if (candDay > scanBound) scanBound = candDay;
    if (candDay < jumpFromDay) jumpFromDay = candDay;
  }

  // Daily/weekly jump: skipped candidates still consume `count`, tallied arithmetically.
  const base = startOfDay(seriesStart);
  if (rule.freq === 'daily') {
    generated = dailyStepsTo(base, intervalOf(rule), jumpFromDay);
    if (untilDay && addDays(base, generated * intervalOf(rule)) > untilDay) return [];
    if (rule.count !== undefined && generated >= rule.count) return [];
  } else if (rule.freq === 'weekly') {
    // Seed before the jump week, not before `jumpFromDay`: the generator re-yields the jump
    // week's pre-target candidates, so seeding with the before-target tally would count them twice.
    const jump = weeklyJump(rule, seriesStart, jumpFromDay);
    generated = weeklyJump(rule, seriesStart, jump.weekStart).tally;
    if (rule.count !== undefined && generated >= rule.count) return [];
    if (untilDay && startOfDay(jumpFromDay).getTime() > untilDay.getTime()) return [];
  } else if (rule.freq === 'monthly' || rule.freq === 'yearly') {
    // Same seeding rule as weekly: tally before the jump period only — the generator
    // re-yields the jump period, so a before-target tally would double-count it.
    const start =
      rule.freq === 'monthly'
        ? monthlyJump(rule, seriesStart, jumpFromDay).cursor
        : yearlyJump(rule, seriesStart, jumpFromDay).cursor;
    generated = jumpTally(rule, seriesStart, start);
    if (rule.count === 0 || (rule.count !== undefined && generated >= rule.count)) return [];
    if (untilDay && startOfDay(jumpFromDay).getTime() > untilDay.getTime()) return [];
  }

  for (const candidate of candidateDates(rule, seriesStart, jumpFromDay)) {
    const day = startOfDay(candidate);
    if (untilDay && day > untilDay) break;
    // `!== undefined`, not truthy: `count: 0` means "no occurrences", and a truthy test
    // would read it as unbounded and expand it forever.
    if (rule.count !== undefined && generated >= rule.count) break;
    generated++;
    if (day > scanBound) break;
    const occKey = toOccKey(candidate);
    if ((rule.exceptions ?? []).includes(occKey)) continue;
    const overrideStart = rule.overrides?.[occKey]?.start;
    const effKey = overrideStart ? dateKeyOf(overrideStart) : null;
    const effParsed = effKey ? parseLocalDate(effKey) : null;
    const effDay = effParsed ? startOfDay(effParsed) : day;
    if (effDay < fromDay || effDay > toDay) continue;
    results.push(buildOccurrence(item, candidate));
  }

  return results;
}

/** Whether an item is active on a single local day. */
export function isItemActiveOnDate(item: Item, date: Date): boolean {
  const start = startOfDay(date);
  if (!item.recurrence) {
    const s = seriesStartOf(item);
    return !!s && startOfDay(s).getTime() === start.getTime();
  }
  return expandOccurrences(item, start, start).length > 0;
}

/** First occurrence at or after `after` (optionally capped at `limit`). */
export function nextOccurrence(item: Item, after: Date, limit = 3660): Occurrence | null {
  const from = startOfDay(after);
  const to = addDays(from, limit);
  const all = expandOccurrences(item, from, to);
  return all.length ? all[0] : null;
}

/** First occurrence within a range, used by the legacy migration. */
export function firstOccurrenceInRange(item: Item, from: Date, to: Date): Occurrence | null {
  const all = expandOccurrences(item, from, to);
  return all.length ? all[0] : null;
}

export function occurrenceKeyForDate(date: Date): string {
  return dateKeyOf(formatISODate(date)) as string;
}

/** Update a single occurrence's state on an item, returning a new item. */
export function withOccurrenceState(
  item: Item,
  occKey: string,
  patch: Partial<OccurrenceState>,
): Item {
  const existing = item.occurrences[occKey] ?? {
    status: 'todo' as OccurrenceStatus,
    completedAt: null,
  };
  return {
    ...item,
    occurrences: { ...item.occurrences, [occKey]: { ...existing, ...patch } },
  };
}

/**
 * Occurrences the head consumes when it stops before `fromKey`, counted exactly as
 * `expandOccurrences` does: candidate days, so a skipped day still uses one of `count`,
 * and both `count` and `until` cap the tally. The split may land between two occurrences,
 * so only days strictly before `fromKey` are counted.
 */
export function occurrencesBeforeKey(item: Item, rule: RecurrenceRule, fromKey: string): number {
  const seriesStart = seriesStartOf(item);
  const boundary = parseLocalDate(fromKey);
  if (!seriesStart || !boundary) return 0;
  const boundaryDay = startOfDay(boundary);
  const untilBound = rule.until ? parseLocalDate(rule.until) : null;
  const untilDay = untilBound ? endOfDay(untilBound) : null;
  let generated = 0;

  // Daily: candidates before `fromKey` are tallied arithmetically (until/count still cap),
  // then the cursor jumps to the first candidate at/after `fromKey`, which ends the count.
  if (rule.freq === 'daily') {
    const base = startOfDay(seriesStart);
    generated = Math.min(
      dailyStepsTo(base, intervalOf(rule), boundaryDay),
      rule.count ?? Number.POSITIVE_INFINITY,
    );
    if (untilDay && generated > 0)
      generated = Math.min(generated, stepsOnOrBefore(base, intervalOf(rule), untilDay) + 1);
    return generated;
  }

  // Weekly: same arithmetic tally as the jump (until still caps via the first candidate at/after
  // the boundary week — see hasOccurrenceOnOrAfter); the generator below stays the oracle for
  // until because candidates must be checked against the bound day-by-day this week only.
  if (rule.freq === 'weekly') {
    generated = weeklyJump(rule, seriesStart, boundaryDay).tally;
    if (rule.count !== undefined) generated = Math.min(generated, rule.count);
    if (untilDay && generated > 0) {
      // Candidates up to and including untilDay: tally before untilDay+1, capped by until.
      const beforeUntilNext = weeklyJump(rule, seriesStart, addDays(startOfDay(untilDay), 1)).tally;
      generated = Math.min(generated, beforeUntilNext);
    }
    return generated;
  }

  // Monthly/yearly: arithmetic tally via the jump; until caps via tally before until+1day.
  if (rule.freq === 'monthly' || rule.freq === 'yearly') {
    generated = jumpTally(rule, seriesStart, boundaryDay);
    if (rule.count !== undefined) generated = Math.min(generated, rule.count);
    if (untilDay && generated > 0) {
      const beforeUntilNext = jumpTally(rule, seriesStart, addDays(startOfDay(untilDay), 1));
      generated = Math.min(generated, beforeUntilNext);
    }
    return generated;
  }

  for (const candidate of candidateDates(rule, seriesStart)) {
    const day = startOfDay(candidate);
    if (untilDay && day > untilDay) break;
    if (rule.count !== undefined && generated >= rule.count) break;
    if (day >= boundaryDay) break;
    generated++;
  }
  return generated;
}

/** Interval steps from `base` to the last candidate at/before `target` (negative when none). */
function stepsOnOrBefore(base: Date, interval: number, target: Date): number {
  const days = differenceInCalendarDays(startOfDay(target), base);
  return days < 0 ? -1 : Math.floor(days / interval);
}

/**
 * Whether a series still has at least one occurrence on or after `fromKey`. Counts candidate
 * days exactly as `expandOccurrences` does, so `count` and `until` cap the tally and a skipped
 * day still consumes a `count` slot. A "this and future" split past this point would leave a
 * tail that expands to zero occurrences, so the caller refuses to write one.
 */
export function hasOccurrenceOnOrAfter(item: Item, fromKey: string): boolean {
  const rule = item.recurrence;
  const seriesStart = seriesStartOf(item);
  const boundary = parseLocalDate(fromKey);
  if (!rule || !seriesStart || !boundary) return false;
  const boundaryDay = startOfDay(boundary);
  const untilBound = rule.until ? parseLocalDate(rule.until) : null;
  const untilDay = untilBound ? endOfDay(untilBound) : null;
  let generated = 0;

  // Daily: `count`/`until` cap the tally arithmetically; a candidate exists on/after
  // `fromKey` exactly when the first at/after it is within both bounds.
  if (rule.freq === 'daily') {
    const base = startOfDay(seriesStart);
    generated = dailyStepsTo(base, intervalOf(rule), boundaryDay);
    if (rule.count !== undefined && generated >= rule.count) return false;
    if (untilDay) return addDays(base, generated * intervalOf(rule)) <= untilDay;
    return true;
  }

  if (rule.freq === 'weekly') {
    const jump = weeklyJump(rule, seriesStart, boundaryDay);
    generated = jump.tally;
    if (rule.count !== undefined && generated >= rule.count) return false;
    if (untilDay) {
      // First candidate at/after boundaryDay must also be <= untilDay.
      // First valid candidate at/after boundaryDay, in week order (Mon week: Sunday last),
      // filtered to >= DTSTART like the walk — a pre-DTSTART weekday must not satisfy `until`.
      const weekStartsOn = rule.weekStartsOn ?? 1;
      const base = startOfDay(seriesStart);
      const byOffset = weeklyWeekdaysOf(rule, seriesStart).sort(
        (a, b) => ((a - weekStartsOn + 7) % 7) - ((b - weekStartsOn + 7) % 7),
      );
      for (let w = 0; w < 2; w++) {
        const week = w === 0 ? jump.weekStart : addDays(jump.weekStart, 7 * intervalOf(rule));
        for (const wd of byOffset) {
          const cand = addDays(week, (wd - weekStartsOn + 7) % 7);
          if (cand.getTime() < boundaryDay.getTime() || cand.getTime() < base.getTime()) continue;
          return cand.getTime() <= untilDay.getTime();
        }
      }
      return false;
    }
    return true;
  }

  if (rule.freq === 'monthly' || rule.freq === 'yearly') {
    generated = jumpTally(rule, seriesStart, boundaryDay);
    if (rule.count !== undefined && generated >= rule.count) return false;
    if (untilDay) {
      // First candidate at/after the boundary must fall within `until`. The jumped
      // generator yields chronological candidates from the jump month/year (discarding
      // pre-DTSTART ones), so skip any still before the boundary — weekly does the same.
      for (const cand of candidateDates(rule, seriesStart, boundaryDay)) {
        if (cand.getTime() < boundaryDay.getTime()) continue;
        return cand.getTime() <= untilDay.getTime();
      }
      return false;
    }
    return true;
  }

  for (const candidate of candidateDates(rule, seriesStart)) {
    const day = startOfDay(candidate);
    if (untilDay && day > untilDay) break;
    if (rule.count !== undefined && generated >= rule.count) break;
    generated++;
    if (day >= boundaryDay) return true;
  }
  return false;
}

/**
 * The grid fields `candidateDates` infers from the series start when they are absent —
 * `byWeekday` for weekly, `byMonthDay` for monthly, `byMonth`/`byMonthDay` for yearly.
 * `RecurrenceEditor.baseRule()` leaves them unset, so this is the shape the editor stores.
 */
function impliedAnchorFields(
  rule: RecurrenceRule,
  anchor: Date,
): Partial<Pick<RecurrenceRule, 'byWeekday' | 'byMonth' | 'byMonthDay'>> {
  const implied: Partial<Pick<RecurrenceRule, 'byWeekday' | 'byMonth' | 'byMonthDay'>> = {};
  if (rule.freq === 'weekly' && !rule.byWeekday?.length) implied.byWeekday = [anchor.getDay()];
  if ((rule.freq === 'monthly' || rule.freq === 'yearly') && !rule.byMonthDay?.length) {
    implied.byMonthDay = [anchor.getDate()];
  }
  if (rule.freq === 'yearly' && !rule.byMonth?.length) implied.byMonth = [anchor.getMonth() + 1];
  return implied;
}

/** Move a local `YYYY-MM-DD[THH:mm]` string by whole days, keeping its time-of-day. */
function shiftLocalDate(value: string, days: number): string {
  const parsed = parseLocalDate(value);
  if (!parsed) return value;
  const moved = formatISODate(addDays(parsed, days));
  return hasTimeComponent(value) ? `${moved}${value.slice(10)}` : moved;
}

/**
 * Split a series: stop the current item before `fromKey` and return a new tail item.
 * The tail carries on from `fromKey` — a count-limited series hands it only what the head
 * did not take, so the two halves still cover the original occurrences exactly once.
 *
 * Moving the tail's start onto the split day must not move any occurrence *date*: the split
 * day is often a clamped one (Aug 31 → Sep 30), and a rule that infers its grid from the
 * series start would have the tail re-derive day 30 instead of 31, shifting every later
 * occurrence a day earlier. The tail therefore carries the implied grid of the pre-split
 * anchor, and a count the head fully consumed stays `0` — an empty tail, never unbounded.
 */
export function splitSeries(
  item: Item,
  fromKey: string,
  tailId: string,
): { head: Item; tail: Item } {
  const rule = item.recurrence;
  if (!rule) return { head: item, tail: item };
  const from = parseLocalDate(fromKey);
  if (!from) return { head: item, tail: item };
  const previous = addDays(from, -1);
  const anchor = seriesStartOf(item);
  const shift = anchor ? differenceInCalendarDays(from, anchor) : 0;
  const consumed = occurrencesBeforeKey(item, rule, fromKey);
  const tailCount = rule.count === undefined ? {} : { count: Math.max(0, rule.count - consumed) };
  const untilBound = rule.until ? parseLocalDate(rule.until) : null;
  // A series that already ended stays ended: the head may not run past its own `until`.
  const headUntil =
    untilBound && untilBound.getTime() < previous.getTime()
      ? formatISODate(untilBound)
      : formatISODate(previous);
  // Per-occurrence state follows the occurrence it describes: the head keeps only what it can
  // still expand (keys before the split), the tail takes everything from the split onward. Keys
  // are local `YYYY-MM-DD`, so a plain string compare orders them correctly.
  const headOccurrences: Item['occurrences'] = {};
  const tailOccurrences: Item['occurrences'] = {};
  for (const [key, state] of Object.entries(item.occurrences ?? {})) {
    if (key < fromKey) headOccurrences[key] = state;
    else tailOccurrences[key] = state;
  }
  const head: Item = {
    ...item,
    recurrence: { ...rule, until: headUntil },
    occurrences: headOccurrences,
    updatedAt: Date.now(),
  };
  const tail: Item = {
    ...item,
    id: tailId,
    start: item.start ? shiftLocalDate(item.start, shift) : item.start,
    end: item.end ? shiftLocalDate(item.end, shift) : item.end,
    dueAt: item.dueAt ? shiftLocalDate(item.dueAt, shift) : item.dueAt,
    recurrence: {
      ...rule,
      ...(anchor ? impliedAnchorFields(rule, anchor) : {}),
      until: rule.until ?? null,
      ...tailCount,
    },
    occurrences: tailOccurrences,
    history: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  return { head, tail };
}
