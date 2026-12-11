import type { Item, OccurrenceOverride, RecurrenceRule, Reminder } from '@/types';
import {
  buildOccurrence,
  occurrenceStartForKey,
  resolveOccurrenceStatus,
} from '@/domain/recurrence';
import { addDays, formatISODate, hasTimeComponent, parseLocalDate } from './date';
import { isPlainObject } from './itemValidation';

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** RFC 5545 §3.1 caps a content line at 75 octets, continuation space included. */
const MAX_LINE_OCTETS = 75;

const utf8 = new TextEncoder();

/** RFC 5545 §3.1: split a content line into <=75-octet physical lines, continuations space-prefixed. */
export function foldLine(line: string): string[] {
  if (utf8.encode(line).length <= MAX_LINE_OCTETS) return [line];
  const folded: string[] = [];
  const push = (chunk: string): void => {
    folded.push(folded.length === 0 ? chunk : ` ${chunk}`);
  };
  let chunk = '';
  let octets = 0;
  for (const char of line) {
    const size = utf8.encode(char).length;
    const limit = folded.length === 0 ? MAX_LINE_OCTETS : MAX_LINE_OCTETS - 1;
    if (chunk && octets + size > limit) {
      push(chunk);
      chunk = '';
      octets = 0;
    }
    chunk += char;
    octets += size;
  }
  if (chunk) push(chunk);
  return folded;
}

function escapeText(value: string): string {
  return (
    value
      // RFC 5545 §3.1 forbids a bare CR in a content line, so normalise CRLF/CR to LF
      // first and let the LF escape below turn it into the `\n` escape sequence.
      .replace(/\r\n?/g, '\n')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\n/g, '\\n')
  );
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function stamp(date: Date): string {
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(
    date.getUTCHours(),
  )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function floating(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}00`;
}

function dateOnly(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

/** `dateOnlyStart` must mirror the emitted DTSTART: DATE value types need a bare `UNTIL`. */
export function recurrenceToRRule(rule: RecurrenceRule, dateOnlyStart: boolean): string {
  const parts = [`FREQ=${rule.freq.toUpperCase()}`, `INTERVAL=${Math.max(1, rule.interval)}`];
  if (rule.byWeekday?.length)
    parts.push(`BYDAY=${rule.byWeekday.map((d) => DAY_CODES[d]).join(',')}`);
  if (rule.freq === 'yearly' && rule.byMonth?.length) {
    parts.push(`BYMONTH=${rule.byMonth.join(',')}`);
  }
  if (rule.byMonthDay?.length && (rule.freq === 'monthly' || rule.freq === 'yearly')) {
    parts.push(`BYMONTHDAY=${rule.byMonthDay.join(',')}`);
  }
  const until = rule.until ? parseLocalDate(rule.until) : null;
  // RFC 5545 §3.3.10: COUNT and UNTIL MUST NOT occur in the same RRULE. A "this and future"
  // split leaves both on the head (the original count plus the split's UNTIL); the UNTIL is
  // the tighter bound there, so it alone is emitted.
  if (until) {
    // Match the floating DTSTART: a `Z` would claim a UTC instant built from local fields.
    parts.push(`UNTIL=${dateOnly(until)}${dateOnlyStart ? '' : 'T235959'}`);
  } else if (rule.count) {
    parts.push(`COUNT=${rule.count}`);
  }
  return parts.join(';');
}

function reminderToAlarm(reminder: Reminder, itemTitle: string, itemStart: string): string[] {
  let trigger: string | null = null;
  if (typeof reminder.offsetMinutes === 'number') {
    const mins = reminder.offsetMinutes;
    const sign = mins < 0 ? '-' : '';
    const abs = Math.abs(mins);
    const days = Math.floor(abs / 1440);
    const hours = Math.floor((abs % 1440) / 60);
    const minutes = abs % 60;
    const datePart = days ? `${days}D` : '';
    const timePart =
      hours || minutes ? `T${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}` : '';
    trigger = abs === 0 ? 'PT0M' : `${sign}P${datePart}${timePart}`;
  } else if (reminder.timeOfDay) {
    // `timeOfDay` is local time-of-day on the item's start day. A relative trigger
    // (PT0M) on a VALUE=DATE event fires at midnight, so emit an absolute UTC
    // DATE-TIME trigger instead; a malformed value falls back to PT0M.
    const match = /^(\d{2}):(\d{2})$/.exec(reminder.timeOfDay);
    const start = parseLocalDate(itemStart);
    if (match && start) {
      const at = new Date(start);
      at.setHours(Number(match[1]), Number(match[2]), 0, 0);
      trigger = `;VALUE=DATE-TIME:${stamp(at)}`;
    } else {
      trigger = 'PT0M';
    }
  } else if (typeof reminder.absolute === 'number') {
    // One-off absolute epoch ms: emit an absolute UTC DATE-TIME trigger, the
    // same form as `timeOfDay` above. Precedence: offsetMinutes, then
    // timeOfDay, then absolute — the first field present wins.
    trigger = `;VALUE=DATE-TIME:${stamp(new Date(reminder.absolute))}`;
  }
  if (!trigger) return [];
  // `trigger` may carry a `;VALUE=...` parameter, which belongs before the colon.
  const triggerLine = trigger.startsWith(';') ? `TRIGGER${trigger}` : `TRIGGER:${trigger}`;
  return [
    'BEGIN:VALARM',
    triggerLine,
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeText(reminder.label ?? itemTitle)}`,
    'END:VALARM',
  ];
}

/**
 * Reminders usable for export. A malformed or legacy row may lack `reminders`
 * entirely or carry a non-array / primitive / non-object entry; mirror the
 * import coercion (`itemValidation.asReminders`) loosely here: a non-array
 * value yields no alarms, and non-object entries are skipped while object
 * entries are passed through to `reminderToAlarm`, which ignores entries
 * without a usable trigger. Valid items are unchanged.
 */
function exportReminders(item: Item): Reminder[] {
  if (!Array.isArray(item.reminders)) return [];
  return item.reminders.filter((entry) => isPlainObject(entry)) as Reminder[];
}

/** True when the item cannot produce a valid VEVENT and is skipped (not thrown). */
function isSkippedInExport(item: Item): boolean {
  // Notes/shopping never become events (retained legacy skip). dueAt-only
  // items are counted as skipped too: a VEVENT needs DTSTART, and this
  // exporter anchors on `start` (dueAt is not substituted) — documented
  // choice per #69 criterion 2, covered by tests below.
  if (item.kind === 'note' || item.kind === 'shopping') return true;
  if (typeof item.start !== 'string' || !item.start) return true;
  return !parseLocalDate(item.start);
}

/** One validated override occurrence: engine-resolved start/end plus raw fields. */
interface OverrideEvent {
  occKey: string;
  start: Date;
  end: Date | null;
  allDay: boolean;
  override: OccurrenceOverride;
  /** Legacy `overrides[key].status === 'cancelled'` (see `resolveOccurrenceStatus`). */
  cancelled: boolean;
}

/** DTSTART/DTEND pair mirroring the master's rules; a non-positive range omits DTEND. */
function dtLines(start: Date, end: Date | null, timed: boolean): string[] {
  if (timed) {
    const lines = [`DTSTART:${floating(start)}`];
    if (end && end.getTime() > start.getTime()) lines.push(`DTEND:${floating(end)}`);
    return lines;
  }
  const lines = [`DTSTART;VALUE=DATE:${dateOnly(start)}`];
  // RFC 5545 §3.6.1: DTEND is exclusive, so a multi-day DATE range ends the day after.
  if (end && dateOnly(end) > dateOnly(start)) {
    lines.push(`DTEND;VALUE=DATE:${dateOnly(addDays(end, 1))}`);
  }
  return lines;
}

/** Valid override occKey: a real calendar day at/after the series DTSTART day. */
function validOccKey(occKey: unknown, startKey: string): string | null {
  if (typeof occKey !== 'string') return null;
  const day = parseLocalDate(occKey);
  // Reject rolled-over keys (`2026-02-30` parses as Mar 2): they never matched.
  if (!day || formatISODate(day) !== occKey || occKey < startKey) return null;
  return occKey;
}

/**
 * Override occurrences worth a `RECURRENCE-ID` VEVENT (#133 Part B): every stored
 * override except an excepted key (the exception wins in `expandOccurrences`, and
 * EXDATE covers it) and a status-only one (no stored edit field). Resolution goes
 * through `buildOccurrence`, so ends and all-day switches match what the app shows.
 */
function overrideEvents(item: Item, start: Date): OverrideEvent[] {
  const rule = item.recurrence;
  if (!rule?.overrides) return [];
  const exceptions = new Set((rule.exceptions ?? []).filter((k) => typeof k === 'string'));
  const startKey = formatISODate(start);
  const events: OverrideEvent[] = [];
  for (const [key, override] of Object.entries(rule.overrides)) {
    if (exceptions.has(key)) continue;
    const occKey = validOccKey(key, startKey);
    if (!occKey || !isPlainObject(override)) continue;
    const day = parseLocalDate(occKey)!;
    const resolved = buildOccurrence(item, day);
    const edited =
      override.start !== undefined ||
      override.end !== undefined ||
      override.allDay !== undefined ||
      override.title !== undefined ||
      override.notes !== undefined ||
      resolved.status === 'cancelled';
    if (!edited) continue;
    const resolvedStart = parseLocalDate(resolved.start);
    if (!resolvedStart) continue;
    events.push({
      occKey,
      start: resolvedStart,
      end: resolved.end ? parseLocalDate(resolved.end) : null,
      allDay: resolved.allDay,
      override: override as OccurrenceOverride,
      cancelled: resolveOccurrenceStatus(item, occKey).status === 'cancelled',
    });
  }
  return events.sort((a, b) => a.occKey.localeCompare(b.occKey));
}

/**
 * `EXDATE` for the master VEVENT from stored exception occKeys (#133 Part A).
 * Values mirror DTSTART: DATE for all-day series, floating DATE-TIME at the
 * series time-of-day for timed ones. Keys that never matched an occurrence
 * are dropped — malformed or rolled-over keys (`2026-02-30`) fail the
 * round-trip check, and keys before DTSTART cannot occur. An overridden
 * occurrence is still generated by the importer from the RRULE, so nothing
 * here may EXDATE it; its `RECURRENCE-ID` override VEVENT is Part B above.
 */
function exdateLine(item: Item, timed: boolean, start: Date): string | null {
  const exceptions = item.recurrence?.exceptions;
  if (!exceptions?.length) return null;
  const startKey = formatISODate(start);
  const values: string[] = [];
  for (const occKey of exceptions) {
    if (typeof occKey !== 'string') continue;
    const day = parseLocalDate(occKey);
    if (!day || formatISODate(day) !== occKey || occKey < startKey) continue;
    values.push(
      timed
        ? floating(
            new Date(
              day.getFullYear(),
              day.getMonth(),
              day.getDate(),
              start.getHours(),
              start.getMinutes(),
            ),
          )
        : dateOnly(day),
    );
  }
  if (!values.length) return null;
  const joined = [...new Set(values)].sort().join(',');
  return timed ? `EXDATE:${joined}` : `EXDATE;VALUE=DATE:${joined}`;
}

/**
 * Export items to an ICS string, plus how many were skipped (notes/shopping,
 * and items without a usable `start` — including dueAt-only items). Cancelled
 * and archived items are excluded without counting as skipped (#133). Valid
 * items produce byte-identical output to the legacy `itemsToICS`; malformed
 * `reminders` never throw. `itemsToICS` remains the string-only wrapper.
 */
export function itemsToICSWithSkipped(items: Item[]): { ics: string; skipped: number } {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//EisenMatrix Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];
  let skipped = 0;

  for (const item of items) {
    // Cancelled/archived items are excluded by design (#133): not failures, so
    // never counted in `skipped` and the Settings toast stays honest.
    if (item.status === 'cancelled' || item.archivedAt != null) continue;
    if (isSkippedInExport(item)) {
      skipped += 1;
      continue;
    }
    const start = parseLocalDate(item.start)!;
    const timed = !item.allDay && hasTimeComponent(item.start);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${item.id}@eisenmatrix`);
    lines.push(`DTSTAMP:${stamp(new Date(item.updatedAt || Date.now()))}`);
    lines.push(`SUMMARY:${escapeText(item.title || 'Untitled')}`);
    if (item.notes) lines.push(`DESCRIPTION:${escapeText(item.notes)}`);
    if (item.kind === 'event' && item.data?.location) {
      lines.push(`LOCATION:${escapeText(item.data.location)}`);
    }
    lines.push(...dtLines(start, parseLocalDate(item.end), timed));
    if (item.recurrence) lines.push(`RRULE:${recurrenceToRRule(item.recurrence, !timed)}`);
    const exdate = item.recurrence ? exdateLine(item, timed, start) : null;
    if (exdate) lines.push(exdate);
    for (const reminder of exportReminders(item)) {
      lines.push(...reminderToAlarm(reminder, item.title, item.start as string));
    }
    lines.push('END:VEVENT');

    // One same-UID `RECURRENCE-ID` VEVENT per moved/edited occurrence (#133 Part B),
    // sorted by the original occurrence. Masters carry no `RECURRENCE-ID`.
    for (const event of overrideEvents(item, start)) {
      const occDay = parseLocalDate(event.occKey)!;
      const occTimed =
        !event.allDay &&
        (timed || (event.override.start ? hasTimeComponent(event.override.start) : false));
      const occStart = parseLocalDate(occurrenceStartForKey(item, event.occKey)) ?? occDay;
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${item.id}@eisenmatrix`);
      lines.push(`DTSTAMP:${stamp(new Date(item.updatedAt || Date.now()))}`);
      lines.push(
        timed
          ? `RECURRENCE-ID:${floating(occStart)}`
          : `RECURRENCE-ID;VALUE=DATE:${dateOnly(occStart)}`,
      );
      lines.push(`SUMMARY:${escapeText(event.override.title ?? item.title)}`);
      const notes = event.override.notes ?? item.notes;
      if (notes) lines.push(`DESCRIPTION:${escapeText(notes)}`);
      if (item.kind === 'event' && item.data?.location) {
        lines.push(`LOCATION:${escapeText(item.data.location)}`);
      }
      lines.push(...dtLines(event.start, event.end, occTimed));
      if (event.cancelled) lines.push('STATUS:CANCELLED');
      for (const reminder of exportReminders(item)) {
        lines.push(
          ...reminderToAlarm(
            reminder,
            event.override.title ?? item.title,
            formatISODate(event.start),
          ),
        );
      }
      lines.push('END:VEVENT');
    }
  }

  lines.push('END:VCALENDAR');
  return { ics: lines.flatMap(foldLine).join('\r\n'), skipped };
}

export function itemsToICS(items: Item[]): string {
  return itemsToICSWithSkipped(items).ics;
}
