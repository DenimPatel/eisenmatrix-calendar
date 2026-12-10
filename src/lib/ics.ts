import type { Item, RecurrenceRule, Reminder } from '@/types';
import { addDays, hasTimeComponent, parseLocalDate } from './date';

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

export function itemsToICS(items: Item[]): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//EisenMatrix Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];

  for (const item of items) {
    if (!item.start || item.kind === 'note' || item.kind === 'shopping') continue;
    const start = parseLocalDate(item.start);
    if (!start) continue;
    const timed = !item.allDay && hasTimeComponent(item.start);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${item.id}@eisenmatrix`);
    lines.push(`DTSTAMP:${stamp(new Date(item.updatedAt || Date.now()))}`);
    lines.push(`SUMMARY:${escapeText(item.title || 'Untitled')}`);
    if (item.notes) lines.push(`DESCRIPTION:${escapeText(item.notes)}`);
    if (item.kind === 'event' && item.data?.location) {
      lines.push(`LOCATION:${escapeText(item.data.location)}`);
    }
    if (timed) {
      lines.push(`DTSTART:${floating(start)}`);
      const end = parseLocalDate(item.end);
      // RFC 5545 §3.8.2.2: DTEND MUST be later than DTSTART. The occurrence engine
      // substitutes the start for an inverted range, so the export does the same by
      // omitting DTEND rather than emitting an invalid one.
      if (end && end.getTime() > start.getTime()) lines.push(`DTEND:${floating(end)}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${dateOnly(start)}`);
      const end = parseLocalDate(item.end);
      // RFC 5545 §3.6.1: DTEND is exclusive, so a multi-day DATE range ends the day after.
      if (end && dateOnly(end) > dateOnly(start)) {
        lines.push(`DTEND;VALUE=DATE:${dateOnly(addDays(end, 1))}`);
      }
    }
    if (item.recurrence) lines.push(`RRULE:${recurrenceToRRule(item.recurrence, !timed)}`);
    for (const reminder of item.reminders) {
      lines.push(...reminderToAlarm(reminder, item.title, item.start));
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.flatMap(foldLine).join('\r\n');
}
