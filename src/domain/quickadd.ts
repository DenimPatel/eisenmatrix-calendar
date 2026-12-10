import {
  addDays,
  addMonths,
  clampDayOfMonth,
  formatISODate,
  parseLocalDate,
  startOfDay,
} from '@/lib/date';
import { newId } from '@/lib/id';
import { createItem, defaultDataFor } from './itemFactory';
import type { Item, ItemKind, Priority, RecurrenceRule } from '@/types';

export interface QuickAddChip {
  field: string;
  label: string;
  value?: string;
}

export interface QuickAddResult {
  raw: string;
  kind: ItemKind;
  title: string;
  tags: string[];
  start: string | null;
  allDay: boolean;
  time: string | null;
  dueAt: string | null;
  recurrence: RecurrenceRule | null;
  urgency: Priority;
  importance: Priority;
  amount?: number;
  currency?: string;
  quantity?: number;
  unit?: string;
  listName?: string;
  chips: QuickAddChip[];
}

const WEEKDAYS: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const WEEKDAY_PATTERN =
  'sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat';

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

const MONTH_PATTERN =
  'january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec';

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const TAIL_SCHEDULE_RE = new RegExp(
  `\\b(?:today|tomorrow|tmr|tonight|next\\s+week|next\\s+month|in\\s+\\d+\\s+(?:days?|weeks?|months?))\\b` +
    `|\\b\\d{4}-\\d{2}-\\d{2}\\b` +
    `|\\b(?:at\\s+)?\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)\\b` +
    `|\\b(?:at\\s+)?(?:[01]?\\d|2[0-3]):[0-5]\\d\\b` +
    `|\\b${MONTH_PATTERN}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b` +
    `|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_PATTERN}\\b` +
    `|\\bnext\\s+(?:${WEEKDAY_PATTERN})\\b`,
  'gi',
);

function isScheduleTail(text: string): boolean {
  return text.replace(TAIL_SCHEDULE_RE, ' ').replace(/[\s.!?,;:…–—-]+/g, '') === '';
}

function nextWeekday(from: Date, weekday: number): Date {
  const d = startOfDay(from);
  const diff = (weekday - d.getDay() + 7) % 7 || 7;
  return addDays(d, diff);
}

function nextMonthDay(from: Date, day: number): Date {
  const d = startOfDay(from);
  const thisMonth = clampDayOfMonth(d.getFullYear(), d.getMonth(), day);
  if (thisMonth > d.getDate()) return new Date(d.getFullYear(), d.getMonth(), thisMonth);
  const next = addMonths(d, 1);
  return new Date(
    next.getFullYear(),
    next.getMonth(),
    clampDayOfMonth(next.getFullYear(), next.getMonth(), day),
  );
}

function monthIndex(name: string): number {
  const key = name
    .toLowerCase()
    .replace(/^sept$/, 'sep')
    .slice(0, 3);
  return MONTHS[key];
}

/** Nearest local date for a month+day: this year if still ahead, else next year. */
function nextMonthNamedDay(from: Date, monthIndexValue: number, day: number): Date {
  const d = startOfDay(from);
  const candidate = new Date(
    d.getFullYear(),
    monthIndexValue,
    clampDayOfMonth(d.getFullYear(), monthIndexValue, day),
  );
  if (candidate > d)
    return new Date(
      d.getFullYear(),
      monthIndexValue,
      clampDayOfMonth(d.getFullYear(), monthIndexValue, day),
    );
  return new Date(
    d.getFullYear() + 1,
    monthIndexValue,
    clampDayOfMonth(d.getFullYear() + 1, monthIndexValue, day),
  );
}

function baseRule(freq: RecurrenceRule['freq'], interval = 1): RecurrenceRule {
  return { freq, interval, weekStartsOn: 1, exceptions: [], overrides: {} };
}

export function describeRecurrence(rule: RecurrenceRule | null): string | null {
  if (!rule) return null;
  const n = rule.interval > 1 ? `every ${rule.interval} ` : 'every ';
  switch (rule.freq) {
    case 'daily':
      return rule.interval > 1 ? `Every ${rule.interval} days` : 'Daily';
    case 'weekly': {
      if (rule.byWeekday?.length) {
        const names = rule.byWeekday
          .map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d])
          .join(', ');
        return `${n}week on ${names}`;
      }
      return rule.interval > 1 ? `Every ${rule.interval} weeks` : 'Weekly';
    }
    case 'monthly': {
      if (rule.byMonthDay?.length) {
        const day = rule.byMonthDay[0];
        return `${n}month on the ${day === -1 ? 'last day' : day}`;
      }
      return rule.interval > 1 ? `Every ${rule.interval} months` : 'Monthly';
    }
    case 'yearly':
      return rule.interval > 1 ? `Every ${rule.interval} years` : 'Yearly';
  }
}

export function parseQuickAdd(input: string, now = new Date()): QuickAddResult {
  let working = ` ${input.trim()} `;
  const tags: string[] = [];
  let urgency: Priority = 'low';
  let importance: Priority = 'low';
  let explicitKind: ItemKind | null = null;
  let isBuy = false;
  let amount: number | undefined;
  let currency: string | undefined;
  let quantity: number | undefined;
  let unit: string | undefined;
  let listName: string | undefined;

  // Tags
  working = working.replace(/#([\w-]+)/g, (_m, tag: string) => {
    tags.push(tag.toLowerCase());
    return ' ';
  });

  // Flags
  if (/!(urgent|high)\b/i.test(working)) {
    urgency = 'high';
    working = working.replace(/!(urgent|high)\b/gi, ' ');
  }
  if (/!important\b/i.test(working)) {
    importance = 'high';
    working = working.replace(/!important\b/gi, ' ');
  }
  if (/!low\b/i.test(working)) {
    urgency = 'low';
    working = working.replace(/!low\b/gi, ' ');
  }

  // Quantities: 2L, 3 kg, 1 pack
  working = working.replace(
    /\b(\d+(?:\.\d+)?)\s*(l|ml|kg|g|lb|oz|pcs|pc|pack|dozen|bunch|can|bottle|box)\b/i,
    (_m, qty: string, u: string) => {
      quantity = Number(qty);
      unit = u.toLowerCase();
      return ' ';
    },
  );

  // Amounts
  working = working.replace(/\$\s?([\d,]+(?:\.\d{1,2})?)/, (_m, amt: string) => {
    amount = Number(amt.replace(/,/g, ''));
    currency = 'USD';
    return ' ';
  });
  if (amount === undefined) {
    working = working.replace(
      /\b([\d,]+(?:\.\d{1,2})?)\s*(usd|dollars?|eur|euros?|gbp|pounds?)\b/i,
      (_m, amt: string, cur: string) => {
        amount = Number(amt.replace(/,/g, ''));
        currency = /eur/i.test(cur) ? 'EUR' : /gbp|pound/i.test(cur) ? 'GBP' : 'USD';
        return ' ';
      },
    );
  }

  // Explicit kind prefix
  const kindPrefix = /^\s*(task|event|habit|goal|bill|shopping|note)\s*:\s*/i.exec(working);
  if (kindPrefix) {
    explicitKind = kindPrefix[1].toLowerCase() as ItemKind;
    working = working.replace(kindPrefix[0], ' ');
  } else if (/^\s*buy\s+/i.test(working)) {
    isBuy = true;
    working = working.replace(/^\s*buy\s+/i, ' ');
  }

  const preRecurrence = working;

  // Recurrence
  let recurrence: RecurrenceRule | null = null;
  const intervalMatch = /\bevery\s+(\d+)\s+(day|days|week|weeks|month|months|year|years)\b/i.exec(
    working,
  );
  if (intervalMatch) {
    const n = Math.max(1, Number(intervalMatch[1]));
    const unitWord = intervalMatch[2].toLowerCase();
    const freq = unitWord.startsWith('day')
      ? 'daily'
      : unitWord.startsWith('week')
        ? 'weekly'
        : unitWord.startsWith('month')
          ? 'monthly'
          : 'yearly';
    recurrence = baseRule(freq, n);
    working = working.replace(intervalMatch[0], ' ');
  } else if (/\bevery\s+day\b|\bdaily\b/i.test(working)) {
    recurrence = baseRule('daily');
    working = working.replace(/\bevery\s+day\b|\bdaily\b/gi, ' ');
  } else if (/\bevery\s+week\b|\bweekly\b/i.test(working)) {
    recurrence = baseRule('weekly');
    working = working.replace(/\bevery\s+week\b|\bweekly\b/gi, ' ');
  } else if (/\bevery\s+month\b|\bmonthly\b/i.test(working)) {
    recurrence = baseRule('monthly');
    working = working.replace(/\bevery\s+month\b|\bmonthly\b/gi, ' ');
  } else if (/\bevery\s+year\b|\byearly\b|\bannually\b/i.test(working)) {
    recurrence = baseRule('yearly');
    working = working.replace(/\bevery\s+year\b|\byearly\b|\bannually\b/gi, ' ');
  }

  // Weekday lists: mon/wed/fri, mon, wed and fri
  const weekdayListRe = new RegExp(
    `\\b((?:${WEEKDAY_PATTERN})(?:\\s*(?:\\/|,|and)\\s*(?:${WEEKDAY_PATTERN}))*)\\b`,
    'gi',
  );
  const everyWeekdayMatch = new RegExp(
    `\\bevery\\s+(?:\\d+\\s+)?weeks?\\s+(?:on\\s+)?(${WEEKDAY_PATTERN})\\b`,
    'i',
  ).exec(preRecurrence);
  const everyWeekday = everyWeekdayMatch
    ? WEEKDAYS[everyWeekdayMatch[1].toLowerCase().slice(0, 3)]
    : null;
  const weekdayGroups = [...working.matchAll(weekdayListRe)];
  const consumed: Array<{ start: number; end: number }> = [];
  const weekdays: number[] = [];
  let loneWeekday: number | null = null;
  for (const group of weekdayGroups) {
    const text = group[0];
    const start = group.index ?? 0;
    const end = start + text.length;
    const before = working.slice(0, start);
    const after = working.slice(end);
    const parts = text.toLowerCase().split(/\s*(?:\/|,|and)\s*/);
    const groupWeekdays = parts
      .map((p) => WEEKDAYS[p.slice(0, 3)])
      .filter((d): d is number => d !== undefined);
    if (!groupWeekdays.length) continue;
    if (groupWeekdays.length > 1) {
      weekdays.push(...groupWeekdays);
      consumed.push({ start, end });
      continue;
    }
    if (/\bnext\s*$/i.test(before)) continue;
    const followsEvery = /\bevery\s*$/i.test(before);
    const weeklyEvery =
      everyWeekday !== null && recurrence?.freq === 'weekly' && groupWeekdays[0] === everyWeekday;
    const isHint =
      followsEvery ||
      weeklyEvery ||
      /\b(on|at|start)\s*$/i.test(before) ||
      after.trim() === '' ||
      isScheduleTail(after);
    if (!isHint) continue;
    if (followsEvery || weeklyEvery) {
      weekdays.push(groupWeekdays[0]);
    } else {
      loneWeekday ??= groupWeekdays[0];
    }
    consumed.push({ start, end });
  }
  for (const range of consumed.sort((a, b) => b.start - a.start)) {
    working = `${working.slice(0, range.start)} ${working.slice(range.end)}`;
  }
  if (weekdays.length) {
    recurrence = recurrence ?? baseRule('weekly');
    recurrence.byWeekday = [...new Set(weekdays)].sort((a, b) => a - b);
    working = working.replace(/\bevery\b/i, ' ');
  }

  // Month day: "on the 5th" — a byMonthDay rule when monthly, else the next such date
  const monthDayMatch = /\bon the (\d{1,2})(?:st|nd|rd|th)?\b/i.exec(working);
  const monthDay = monthDayMatch ? Number(monthDayMatch[1]) : null;
  let monthDayApplied = false;
  if (monthDay !== null && recurrence?.freq === 'monthly') {
    recurrence.byMonthDay = [monthDay];
    monthDayApplied = true;
  }

  // Time
  let time: string | null = null;
  const ampm = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(working);
  if (ampm) {
    let hour = Number(ampm[1]) % 12;
    if (ampm[3].toLowerCase() === 'pm') hour += 12;
    time = `${String(hour).padStart(2, '0')}:${ampm[2] ?? '00'}`;
    working = working.replace(ampm[0], ' ');
  } else {
    const hhmm = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(working);
    if (hhmm) {
      time = `${hhmm[1].padStart(2, '0')}:${hhmm[2]}`;
      working = working.replace(hhmm[0], ' ');
    }
  }

  // Dates
  let dateKey: string | null = null;
  let monthOffset = 0;
  let dayOffset = 0;

  if (/\btoday\b/i.test(working)) {
    working = working.replace(/\btoday\b/gi, ' ');
  } else if (/\btomorrow\b|\btmr\b/i.test(working)) {
    dayOffset = 1;
    working = working.replace(/\btomorrow\b|\btmr\b/gi, ' ');
  } else if (/\btonight\b/i.test(working)) {
    if (!time) time = '20:00';
    working = working.replace(/\btonight\b/gi, ' ');
  } else if (/\bnext week\b/i.test(working)) {
    dayOffset = 7;
    working = working.replace(/\bnext week\b/gi, ' ');
  } else if (/\bnext month\b/i.test(working)) {
    monthOffset = 1;
    working = working.replace(/\bnext month\b/gi, ' ');
  } else {
    const inMatch = /\bin (\d+)\s+(day|days|week|weeks|month|months)\b/i.exec(working);
    if (inMatch) {
      const n = Number(inMatch[1]);
      const u = inMatch[2].toLowerCase();
      if (u.startsWith('day')) dayOffset = n;
      else if (u.startsWith('week')) dayOffset = n * 7;
      else monthOffset = n;
      working = working.replace(inMatch[0], ' ');
    }
  }

  const isoMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(working);
  if (isoMatch) {
    dateKey = isoMatch[1];
    working = working.replace(isoMatch[0], ' ');
  }

  // Month names always need a day number, so "may call mom" stays a title.
  if (!dateKey) {
    const monthFirst = new RegExp(
      `\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?\\b`,
      'i',
    ).exec(working);
    const dayFirst = new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_PATTERN})\\.?\\s*,?\\s*(\\d{4})?\\b`,
      'i',
    ).exec(working);
    const found = monthFirst
      ? {
          month: monthFirst[1],
          day: Number(monthFirst[2]),
          year: monthFirst[3] ? Number(monthFirst[3]) : undefined,
          match: monthFirst[0],
        }
      : dayFirst
        ? {
            month: dayFirst[2],
            day: Number(dayFirst[1]),
            year: dayFirst[3] ? Number(dayFirst[3]) : undefined,
            match: dayFirst[0],
          }
        : null;
    if (found) {
      const monthIdx = monthIndex(found.month);
      const day = found.day;
      if (monthIdx >= 0 && day >= 1 && day <= 31) {
        const year = found.year ?? now.getFullYear();
        if (found.year) {
          dateKey = formatISODate(new Date(year, monthIdx, clampDayOfMonth(year, monthIdx, day)));
        } else {
          dateKey = formatISODate(nextMonthNamedDay(now, monthIdx, day));
        }
        working = working.replace(found.match, ' ');
      }
    }
  }

  if (!dateKey) {
    const nextWeekdayMatch = new RegExp(`\\bnext\\s+(${WEEKDAY_PATTERN})\\b`, 'i').exec(working);
    if (nextWeekdayMatch) {
      const target = nextWeekday(now, WEEKDAYS[nextWeekdayMatch[1].toLowerCase().slice(0, 3)]);
      dateKey = formatISODate(target);
      working = working.replace(nextWeekdayMatch[0], ' ');
    }
  }

  if (!dateKey) {
    if (loneWeekday !== null) {
      dateKey = formatISODate(nextWeekday(now, loneWeekday));
    } else if (!monthDayApplied && monthDay !== null && monthDay >= 1 && monthDay <= 31) {
      dateKey = formatISODate(nextMonthDay(now, monthDay));
      monthDayApplied = true;
    } else {
      let base = now;
      if (monthOffset) base = addMonths(base, monthOffset);
      if (dayOffset) base = addDays(base, dayOffset);
      dateKey = formatISODate(base);
    }
  }

  if (monthDayApplied && monthDayMatch) working = working.replace(monthDayMatch[0], ' ');

  // List alias: #groceries becomes a tag; derive a list name for shopping.
  if (tags.includes('groceries') || isBuy) listName = 'Groceries';

  // Bare quantities without a unit: "x2 milk", "milk x2", "2 x milk"; a plain
  // number only counts in shopping context, so "no 2" stays a title.
  if (quantity === undefined) {
    const xMatch =
      /\bx\s*(\d+(?:\.\d+)?)\b/i.exec(working) ?? /\b(\d+(?:\.\d+)?)\s*x\b/i.exec(working);
    if (xMatch) {
      quantity = Number(xMatch[1]);
      working = working.replace(xMatch[0], ' ');
    } else if (isBuy || tags.includes('groceries') || tags.includes('shopping')) {
      const bare = /\b(\d+(?:\.\d+)?)\b/.exec(working);
      if (bare) {
        quantity = Number(bare[1]);
        working = working.replace(bare[0], ' ');
      }
    }
  }

  // Kind inference
  let kind: ItemKind = explicitKind ?? 'task';
  if (!explicitKind) {
    if (isBuy || tags.includes('groceries') || tags.includes('shopping')) kind = 'shopping';
    else if (
      amount !== undefined &&
      /pay|bill|due|invoice|rent|electricity|water|internet|subscription|phone|insurance/i.test(
        input,
      )
    )
      kind = 'bill';
  }

  const titleRaw = collapse(working)
    .replace(/^[\s\-–—/]+/, '')
    .trim();
  const title = titleRaw ? titleRaw.charAt(0).toUpperCase() + titleRaw.slice(1) : '';

  const allDay = !time;
  const start = allDay ? dateKey : `${dateKey}T${time}`;

  const chips: QuickAddChip[] = [{ field: 'kind', label: kind }];
  chips.push({ field: 'date', label: dateKey });
  if (time) chips.push({ field: 'time', label: time });
  const recurrenceLabel = describeRecurrence(recurrence);
  if (recurrenceLabel) chips.push({ field: 'recurrence', label: recurrenceLabel });
  if (amount !== undefined)
    chips.push({ field: 'amount', label: `${currency ?? 'USD'} ${amount}` });
  if (quantity !== undefined)
    chips.push({ field: 'quantity', label: `${quantity}${unit ? ` ${unit}` : ''}` });
  if (urgency === 'high') chips.push({ field: 'urgency', label: 'Urgent' });
  if (importance === 'high') chips.push({ field: 'importance', label: 'Important' });
  for (const tag of tags) chips.push({ field: 'tag', label: `#${tag}` });

  return {
    raw: input,
    kind,
    title,
    tags,
    start,
    allDay,
    time,
    dueAt: start,
    recurrence,
    urgency,
    importance,
    amount,
    currency,
    quantity,
    unit,
    listName,
    chips,
  };
}

export const NOTE_TITLE_MAX = 80;

export interface NoteDraft {
  title: string;
  notes: string;
}

/** Split a quick-captured note into title/body; text past the title cap becomes body. */
export function splitNoteDraft(text: string): NoteDraft {
  const [firstLine = '', ...restLines] = text.replace(/\r\n?/g, '\n').split('\n');
  const title = firstLine.slice(0, NOTE_TITLE_MAX);
  const overflow = firstLine.slice(NOTE_TITLE_MAX);
  return { title, notes: overflow ? [overflow, ...restLines].join('\n') : restLines.join('\n') };
}

/**
 * Build a kind's data payload from a parse, carrying only the parsed fields that
 * apply to that kind. Always derived from the parse so changing kind and back
 * restores the original values.
 */
export function quickAddDataFor(kind: ItemKind, parsed: QuickAddResult): Item['data'] {
  const data: Record<string, unknown> = { ...defaultDataFor(kind) };
  if (kind === 'shopping') {
    if (parsed.quantity !== undefined) data.quantity = parsed.quantity;
    if (parsed.unit !== undefined) data.unit = parsed.unit;
  } else if (kind === 'bill') {
    if (parsed.amount !== undefined) data.amount = parsed.amount;
    if (parsed.currency !== undefined) data.currency = parsed.currency;
    data.payee = parsed.title;
  }
  return data as Item['data'];
}

export interface QuickAddOverrides {
  kind: ItemKind;
  date?: string | null;
  time?: string | null;
}

const NON_RECURRING_KINDS: readonly ItemKind[] = ['note'];

function kindCarriesField(
  kind: ItemKind,
  parsed: QuickAddResult,
  field: 'amount' | 'quantity',
): boolean {
  return field in (quickAddDataFor(kind, parsed) as Record<string, unknown>);
}

/**
 * Chips describing the row a commit would create, after the Kind/Date/Time
 * overrides. Without an override it reproduces `parsed.chips` exactly; with one
 * it drops chips for fields the effective kind does not carry.
 */
export function quickAddPreviewChips(
  parsed: QuickAddResult,
  overrides: QuickAddOverrides,
): QuickAddChip[] {
  const kindChanged = overrides.kind !== parsed.kind;
  const chips: QuickAddChip[] = [{ field: 'kind', label: overrides.kind }];
  const dateKey = overrides.date || parsed.start?.slice(0, 10) || '';
  chips.push({ field: 'date', label: dateKey });

  const time = overrides.time || parsed.time;
  if (time) chips.push({ field: 'time', label: time });

  if (parsed.recurrence && (!kindChanged || !NON_RECURRING_KINDS.includes(overrides.kind))) {
    const label = describeRecurrence(parsed.recurrence);
    if (label) chips.push({ field: 'recurrence', label });
  }

  if (
    parsed.amount !== undefined &&
    (!kindChanged || kindCarriesField(overrides.kind, parsed, 'amount'))
  ) {
    chips.push({ field: 'amount', label: `${parsed.currency ?? 'USD'} ${parsed.amount}` });
  }

  if (
    parsed.quantity !== undefined &&
    (!kindChanged || kindCarriesField(overrides.kind, parsed, 'quantity'))
  ) {
    chips.push({
      field: 'quantity',
      label: `${parsed.quantity}${parsed.unit ? ` ${parsed.unit}` : ''}`,
    });
  }

  if (parsed.urgency === 'high') chips.push({ field: 'urgency', label: 'Urgent' });
  if (parsed.importance === 'high') chips.push({ field: 'importance', label: 'Important' });
  for (const tag of parsed.tags) chips.push({ field: 'tag', label: `#${tag}` });

  return chips;
}

/** Convert a parsed quick-add into a fully-formed Item. */
export function quickAddToItem(parsed: QuickAddResult): Item {
  const data: Record<string, unknown> = {};
  if (parsed.kind === 'bill') {
    data.amount = parsed.amount ?? 0;
    data.currency = parsed.currency ?? 'USD';
    data.payee = parsed.title;
    data.autopay = false;
    data.payments = {};
  }
  if (parsed.kind === 'shopping') {
    data.quantity = parsed.quantity ?? 1;
    data.unit = parsed.unit;
    data.purchased = false;
  }
  if (parsed.kind === 'habit') {
    data.target = { count: 1, per: 'day' };
    data.streak = { current: 0, best: 0, lastAt: null };
  }
  if (parsed.kind === 'goal') {
    data.metric = { type: 'binary' };
    data.horizon = 'month';
  }
  if (parsed.kind === 'note') {
    data.pinned = false;
  }

  const item = createItem({
    kind: parsed.kind,
    title: parsed.title || 'Untitled',
    start: parsed.start,
    allDay: parsed.allDay,
    dueAt: parsed.dueAt,
    tags: parsed.tags,
    urgency: parsed.urgency,
    importance: parsed.importance,
    data: data as never,
  });
  // A habit only makes sense as a series; default it to daily so streaks are computable.
  item.recurrence = parsed.recurrence ?? (parsed.kind === 'habit' ? baseRule('daily') : null);
  item.updatedAt = Date.now();
  return item;
}

export interface ShoppingLineDraft {
  title: string;
  tags: string[];
  quantity: number;
  unit?: string;
}

/** Split pasted lines through `parseQuickAdd`; a titled-less line (e.g. "2L") is a failure. */
export function parseShoppingLines(text: string) {
  const items: ShoppingLineDraft[] = [];
  const failures: Array<{ line: number; raw: string }> = [];
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .forEach((raw, index) => {
      if (!raw.trim()) return;
      const parsed = parseQuickAdd(raw);
      if (!parsed.title) failures.push({ line: index + 1, raw: raw.trim() });
      else
        items.push({
          title: parsed.title,
          tags: [...parsed.tags],
          quantity: parsed.quantity && parsed.quantity > 0 ? parsed.quantity : 1,
          unit: parsed.unit,
        });
    });
  return { items, failures, count: items.length + failures.length };
}

/** Stable id helper so quick-add chips can be keyed in the UI. */
export function chipId(chip: QuickAddChip, index: number): string {
  return `${chip.field}-${index}-${newId().slice(0, 4)}`;
}

export function isValidParsedDate(value: string | null): boolean {
  return !!value && !!parseLocalDate(value);
}
