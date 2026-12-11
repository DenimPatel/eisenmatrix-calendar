import { describe, expect, it } from 'vitest';
import { foldLine, itemsToICS, itemsToICSWithSkipped, recurrenceToRRule } from './ics';
import { createItem } from '@/domain/itemFactory';
import { expandOccurrences, splitSeries } from '@/domain/recurrence';
import type { Item, RecurrenceRule } from '@/types';

describe('ics', () => {
  it('serialises weekly byWeekday rules', () => {
    const rule: RecurrenceRule = {
      freq: 'weekly',
      interval: 1,
      byWeekday: [1, 3, 5],
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };
    expect(recurrenceToRRule(rule, false)).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR');
  });

  it('normalises CRLF in text fields so no raw CR reaches a content line', () => {
    const item = createItem({
      kind: 'event',
      title: 'Sync\r\nstandup',
      start: '2024-05-01T09:00',
      allDay: false,
    });
    item.notes = 'line1\r\nline2\rline3';
    if (item.kind === 'event') item.data.location = 'Room A\r\nFloor 2';

    const ics = itemsToICS([item]);
    // The only CR allowed is the first octet of the CRLF record separator.
    expect(ics.replace(/\r\n/g, '')).not.toContain('\r');
    expect(ics).toContain('SUMMARY:Sync\\nstandup');
    expect(ics).toContain('DESCRIPTION:line1\\nline2\\nline3');
    expect(ics).toContain('LOCATION:Room A\\nFloor 2');
  });

  it('omits DTEND when a timed end is not later than the start', () => {
    const item = createItem({
      kind: 'event',
      title: 'Backwards',
      start: '2026-01-05T10:00',
      end: '2026-01-05',
      allDay: false,
    });
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('DTSTART:20260105T100000');
    expect(lines.some((line) => line.startsWith('DTEND'))).toBe(false);
  });

  it('never emits a DTEND at or before its DTSTART', () => {
    const cases: Item[] = [
      createItem({
        kind: 'event',
        title: 'Inverted',
        start: '2026-01-05T10:00',
        end: '2026-01-05T09:00',
        allDay: false,
      }),
      createItem({
        kind: 'event',
        title: 'Equal',
        start: '2026-01-05T10:00',
        end: '2026-01-05T10:00',
        allDay: false,
      }),
      createItem({
        kind: 'event',
        title: 'Forward',
        start: '2026-01-05T10:00',
        end: '2026-01-05T11:30',
        allDay: false,
      }),
    ];

    for (const event of itemsToICS(cases).split('BEGIN:VEVENT').slice(1)) {
      const lines = event.split('\r\n');
      const start = lines.find((line) => line.startsWith('DTSTART:'))!;
      const end = lines.find((line) => line.startsWith('DTEND:'));
      // Floating stamps are fixed-width local, so a string compare is a time compare.
      if (end) expect(end.slice('DTEND:'.length) > start.slice('DTSTART:'.length)).toBe(true);
    }
  });

  it('exports events with alarms and escapes text', () => {
    const item = createItem({
      kind: 'event',
      title: 'Sync, daily; standup',
      start: '2024-05-01T09:00',
      allDay: false,
    });
    item.reminders = [{ id: 'r1', offsetMinutes: -30 }];
    item.recurrence = {
      freq: 'weekly',
      interval: 1,
      byWeekday: [3],
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };
    const ics = itemsToICS([item]);
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('DTSTART:20240501T090000');
    expect(ics).toContain('RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=WE');
    expect(ics).not.toContain('UNTIL=');
    expect(ics).toContain('TRIGGER:-PT30M');
    expect(ics).toContain('SUMMARY:Sync\\, daily\\; standup');
  });

  it('exports a timeOfDay reminder as an absolute UTC trigger, not midnight', () => {
    const item = createItem({
      kind: 'task',
      title: 'Water plants',
      start: '2026-12-07',
      allDay: true,
    });
    item.reminders = [{ id: 'r1', timeOfDay: '18:30' }];
    const lines = itemsToICS([item]).split('\r\n');
    // 18:30 local on 2026-12-07, formatted in UTC via the same `stamp` helper as DTSTAMP.
    const expected = new Date(2026, 11, 7, 18, 30, 0, 0);
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${expected.getUTCFullYear()}${pad(expected.getUTCMonth() + 1)}${pad(
      expected.getUTCDate(),
    )}T${pad(expected.getUTCHours())}${pad(expected.getUTCMinutes())}00Z`;
    expect(lines).toContain(`TRIGGER;VALUE=DATE-TIME:${stamp}`);
    expect(lines).not.toContain('TRIGGER:PT0M');
  });

  it('exports an absolute reminder as a VALUE=DATE-TIME trigger', () => {
    const item = createItem({
      kind: 'task',
      title: 'Water plants',
      start: '2026-12-07',
      allDay: true,
    });
    item.reminders = [{ id: 'r2', absolute: Date.UTC(2026, 11, 7, 15, 0) }];
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('BEGIN:VALARM');
    expect(lines).toContain('TRIGGER;VALUE=DATE-TIME:20261207T150000Z');
    expect(lines).toContain('END:VALARM');
  });

  it('prefers offsetMinutes over absolute when both are present', () => {
    const item = createItem({
      kind: 'task',
      title: 'Water plants',
      start: '2026-12-07',
      allDay: true,
    });
    item.reminders = [{ id: 'r2', offsetMinutes: -30, absolute: Date.UTC(2026, 11, 7, 15, 0) }];
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('TRIGGER:-PT30M');
    expect(lines.some((line) => line.startsWith('TRIGGER;VALUE=DATE-TIME'))).toBe(false);
  });

  it('falls back to PT0M for a malformed timeOfDay without throwing', () => {
    const item = createItem({
      kind: 'task',
      title: 'Water plants',
      start: '2026-12-07',
      allDay: true,
    });
    item.reminders = [{ id: 'r1', timeOfDay: 'half past six' }];
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('TRIGGER:PT0M');
  });

  it('exports all-day items as VALUE=DATE and skips notes/shopping', () => {
    const task = createItem({ kind: 'task', title: 'Pay rent', start: '2024-05-05', allDay: true });
    const note = createItem({ kind: 'note', title: 'Idea' });
    const ics = itemsToICS([task, note]);
    expect(ics).toContain('DTSTART;VALUE=DATE:20240505');
    expect(ics).not.toContain('Idea');
  });

  it('emits an exclusive DTEND for a multi-day all-day item', () => {
    const item = createItem({
      kind: 'event',
      title: 'Retreat',
      start: '2024-05-06',
      end: '2024-05-09',
      allDay: true,
    });
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('DTSTART;VALUE=DATE:20240506');
    expect(lines).toContain('DTEND;VALUE=DATE:20240510');
  });

  it('omits DTEND for a one-day all-day item', () => {
    const item = createItem({
      kind: 'event',
      title: 'Holiday',
      start: '2024-05-06',
      end: '2024-05-06',
      allDay: true,
    });
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('DTSTART;VALUE=DATE:20240506');
    expect(lines.some((line) => line.startsWith('DTEND'))).toBe(false);
  });

  it('clamps a month-end all-day DTEND to a valid date', () => {
    const item = createItem({
      kind: 'event',
      title: 'January project',
      start: '2024-01-31',
      end: '2024-02-03',
      allDay: true,
    });
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('DTSTART;VALUE=DATE:20240131');
    expect(lines).toContain('DTEND;VALUE=DATE:20240204');
  });

  it('does not throw for an event whose data is missing', () => {
    const item = {
      ...createItem({ kind: 'event', title: 'No data', start: '2024-05-01' }),
      data: undefined,
    } as unknown as Item;

    expect(() => itemsToICS([item])).not.toThrow();
    expect(itemsToICS([item])).toContain('SUMMARY:No data');
  });

  it('exports an item with no reminders field as a VEVENT with no VALARM', () => {
    const base = createItem({ kind: 'event', title: 'No reminders', start: '2024-05-01T09:00' });
    const { reminders: _dropped, ...rest } = base;
    const item = rest as unknown as Item;

    let ics: string;
    expect(() => {
      ics = itemsToICS([item]);
    }).not.toThrow();
    expect(ics!).toContain('BEGIN:VCALENDAR');
    expect(ics!).toContain('BEGIN:VEVENT');
    expect(ics!).toContain('SUMMARY:No reminders');
    expect(ics!).not.toContain('VALARM');
    expect(itemsToICSWithSkipped([item]).skipped).toBe(0);
  });

  it('does not throw for reminders:null or non-array primitives', () => {
    const base = createItem({ kind: 'event', title: 'Bad reminders', start: '2024-05-01T09:00' });
    for (const bad of [null, 'soon', 42, { id: 'r1' }]) {
      const item = { ...base, reminders: bad } as unknown as Item;
      expect(() => itemsToICS([item])).not.toThrow();
      const ics = itemsToICS([item]);
      expect(ics).toContain('BEGIN:VEVENT');
      expect(ics).not.toContain('VALARM');
    }
  });

  it('skips malformed reminder entries and keeps valid ones identical', () => {
    const item = createItem({
      kind: 'event',
      title: 'Mixed reminders',
      start: '2024-05-01T09:00',
      allDay: false,
    });
    item.reminders = [
      null,
      'junk',
      42,
      { id: 'r1', offsetMinutes: -30 },
      { id: 'r2' },
    ] as unknown as Item['reminders'];

    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('TRIGGER:-PT30M');
    expect(lines.filter((line) => line === 'BEGIN:VALARM')).toHaveLength(1);
  });

  it('skips items that cannot produce a valid VEVENT and completes the export', () => {
    const valid = createItem({ kind: 'event', title: 'Kept', start: '2024-05-01T09:00' });
    const noStart = createItem({ kind: 'task', title: 'No start' });
    noStart.dueAt = '2024-05-02';
    const note = createItem({ kind: 'note', title: 'Note title' });

    const result = itemsToICSWithSkipped([valid, noStart, note]);
    expect(result.skipped).toBe(2);
    expect(result.ics).toContain('BEGIN:VEVENT');
    expect(result.ics).toContain('SUMMARY:Kept');
    expect(result.ics).not.toContain('No start');
    expect(result.ics).not.toContain('Note title');
    expect(itemsToICS([valid, noStart, note])).toBe(result.ics);
  });

  it('counts dueAt-only items as skipped (documented choice)', () => {
    const dueOnly = createItem({ kind: 'task', title: 'Due only' });
    dueOnly.dueAt = '2024-05-02T09:00';

    const result = itemsToICSWithSkipped([dueOnly]);
    expect(result.skipped).toBe(1);
    expect(result.ics).not.toContain('BEGIN:VEVENT');
    expect(result.ics).toContain('BEGIN:VCALENDAR');
  });

  it('excludes cancelled and archived items entirely without counting them skipped', () => {
    const cancelled = createItem({
      kind: 'event',
      title: 'Cancelled meet',
      start: '2024-05-01T09:00',
      status: 'cancelled',
    });
    const archived = createItem({ kind: 'task', title: 'Archived work', start: '2024-05-05' });
    archived.archivedAt = Date.UTC(2024, 4, 6);
    const noStartCancelled = createItem({
      kind: 'task',
      title: 'Cancelled no-start',
      status: 'cancelled',
    });
    const kept = createItem({ kind: 'event', title: 'Kept meet', start: '2024-05-01T10:00' });
    const dueOnly = createItem({ kind: 'task', title: 'Due only' });
    dueOnly.dueAt = '2024-05-02T09:00';

    for (const excluded of [cancelled, archived, noStartCancelled]) {
      expect(itemsToICS([excluded])).not.toContain(excluded.title);
      expect(itemsToICS([excluded])).not.toContain('BEGIN:VEVENT');
      expect(itemsToICSWithSkipped([excluded]).skipped).toBe(0);
    }
    const active = itemsToICS([kept]);
    const mixed = itemsToICSWithSkipped([cancelled, archived, kept, noStartCancelled, dueOnly]);
    // #69 skipped-count unchanged for dueAt-only; cancelled/archived not counted.
    expect(mixed.skipped).toBe(1);
    expect(mixed.ics).toContain('SUMMARY:Kept meet');
    expect(mixed.ics).not.toContain('Cancelled meet');
    expect(mixed.ics).not.toContain('Archived work');
    // Active item bytes identical with and without excluded neighbours.
    expect(itemsToICS([cancelled, archived, kept])).toBe(active);
  });

  it('emits comma-joined floating EXDATE values for timed exceptions, sorted and deduped', () => {
    const item = createItem({
      kind: 'event',
      title: 'Standup',
      start: '2026-01-05T09:30',
      allDay: false,
    });
    item.recurrence = {
      freq: 'weekly',
      interval: 1,
      weekStartsOn: 1,
      exceptions: ['2026-01-19', '2026-01-12', '2026-01-19'],
      overrides: {},
    };
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('EXDATE:20260112T093000,20260119T093000');
    expect(lines.filter((line) => line.startsWith('EXDATE'))).toHaveLength(1);
    expect(lines).toContain('DTSTART:20260105T093000');

    // Local expansion agrees: exception days dropped, the rest kept.
    const itemWeekly = createItem({
      kind: 'event',
      title: 'Standup',
      start: '2026-01-05T09:00',
      allDay: false,
    });
    itemWeekly.recurrence = {
      freq: 'weekly',
      interval: 1,
      weekStartsOn: 1,
      exceptions: ['2026-01-12', '2026-01-19'],
      overrides: {},
    };
    const keys = expandOccurrences(itemWeekly, new Date(2026, 0, 1), new Date(2026, 0, 31)).map(
      (o) => o.occKey,
    );
    expect(keys).toEqual(['2026-01-05', '2026-01-26']);
  });

  it('emits DATE-form EXDATE for all-day series and drops pre-DTSTART / malformed exceptions', () => {
    const item = createItem({ kind: 'task', title: 'Gym', start: '2026-01-05', allDay: true });
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: ['2026-01-04', '2026-01-07', 'junk', '2026-02-30', '2026-01-08'],
      overrides: {},
    };
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('EXDATE;VALUE=DATE:20260107,20260108');
    expect(lines).not.toContain('EXDATE;VALUE=DATE:20260104');
    expect(lines.some((line) => line.includes('20260230'))).toBe(false);
  });

  it('emits no EXDATE when exceptions are empty, non-recurring, or all invalid', () => {
    const recurring = createItem({
      kind: 'event',
      title: 'Clean',
      start: '2026-01-05T09:00',
      allDay: false,
    });
    recurring.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };
    const plain = createItem({ kind: 'event', title: 'Plain', start: '2026-01-05T09:00' });
    const invalidOnly = createItem({
      kind: 'task',
      title: 'Invalid only',
      start: '2026-01-05',
      allDay: true,
    });
    invalidOnly.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: ['2026-01-04', 'not-a-date'],
      overrides: {},
    };
    for (const item of [recurring, plain, invalidOnly]) {
      expect(itemsToICS([item])).not.toContain('EXDATE');
    }
  });

  const timed = (patch: Partial<RecurrenceRule>, title: string, end?: string): Item => {
    const item = createItem({
      kind: 'event',
      title,
      start: '2026-01-05T09:00',
      end,
      allDay: false,
    });
    item.recurrence = {
      freq: 'weekly',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
      ...patch,
    };
    return item;
  };

  it('keeps overridden occurrences out of EXDATE and emits a RECURRENCE-ID event (Part B)', () => {
    const item = timed(
      { exceptions: ['2026-01-12'], overrides: { '2026-01-19': { start: '2026-01-20T10:00' } } },
      'Moved meet',
    );
    const ics = itemsToICS([item]);
    expect(ics).toContain('EXDATE:20260112T090000');
    expect(ics).not.toContain('EXDATE:20260119T090000');
    expect(ics).toContain('RECURRENCE-ID:20260119T090000');
    expect(ics).toContain('DTSTART:20260120T100000');
  });

  it('emits a same-UID RECURRENCE-ID VEVENT for a moved occurrence, master first', () => {
    const item = timed(
      { overrides: { '2026-01-12': { start: '2026-01-13T11:00', end: '2026-01-13T12:30' } } },
      'Planning',
      '2026-01-05T10:00',
    );
    const events = itemsToICS([item]).split('BEGIN:VEVENT').slice(1);
    expect(events).toHaveLength(2);
    const [master, override] = events;
    expect(master).toContain('DTSTART:20260105T090000');
    expect(master).not.toContain('RECURRENCE-ID');
    expect(override).toContain(`UID:${item.id}@eisenmatrix`);
    expect(override).toContain('RECURRENCE-ID:20260112T090000');
    expect(override).toContain('DTSTART:20260113T110000');
    expect(override).toContain('DTEND:20260113T123000');
    expect(override).not.toContain('RRULE');
  });

  it('emits DATE RECURRENCE-ID / DTSTART for a moved all-day occurrence', () => {
    const item = createItem({
      kind: 'event',
      title: 'Retreat',
      start: '2026-01-05',
      end: '2026-01-06',
      allDay: true,
    });
    item.recurrence = {
      freq: 'weekly',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: { '2026-01-12': { start: '2026-01-13' } },
    };
    const ics = itemsToICS([item]);
    expect(ics).toContain('RECURRENCE-ID;VALUE=DATE:20260112');
    expect(ics).toContain('DTSTART;VALUE=DATE:20260113');
    // Engine all-day end is the start day itself, so no exclusive DTEND is emitted.
    expect(ics.split('BEGIN:VEVENT').slice(1)[1]).not.toContain('DTEND');
  });

  it('lets an exception win over an override on the same key (EXDATE only)', () => {
    const item = timed(
      { exceptions: ['2026-01-12'], overrides: { '2026-01-12': { start: '2026-01-13T10:00' } } },
      'Won',
    );
    const ics = itemsToICS([item]);
    expect(ics).toContain('EXDATE:20260112T090000');
    expect(ics).not.toContain('RECURRENCE-ID');
    expect(
      expandOccurrences(item, new Date(2026, 0, 1), new Date(2026, 0, 31)).map((o) => o.occKey),
    ).not.toContain('2026-01-12');
  });

  it('emits STATUS:CANCELLED for a cancelled override and none for a status-only override', () => {
    const cancelled = timed({ overrides: { '2026-01-12': { status: 'cancelled' } } }, 'Dropped');
    const cancelledIcs = itemsToICS([cancelled]);
    expect(cancelledIcs).toContain('RECURRENCE-ID:20260112T090000');
    expect(cancelledIcs).toContain('STATUS:CANCELLED');
    expect(cancelledIcs).toContain('DTSTART:20260112T090000');
    const doneIcs = itemsToICS([
      timed({ overrides: { '2026-01-12': { status: 'done' } } }, 'Kept'),
    ]);
    expect(doneIcs).not.toContain('RECURRENCE-ID');
    expect(doneIcs).not.toContain('STATUS:CANCELLED');
  });

  it('sorts override VEVENTs by RECURRENCE-ID and carries their title/notes', () => {
    const item = timed(
      {
        overrides: {
          '2026-01-26': { title: 'Late sync' },
          '2026-01-12': { start: '2026-01-13T10:00', notes: 'Moved room' },
        },
      },
      'Weekly sync',
    );
    const ics = itemsToICS([item]);
    expect([...ics.matchAll(/RECURRENCE-ID:(\S+)/g)].map((m) => m[1])).toEqual([
      '20260112T090000',
      '20260126T090000',
    ]);
    expect(ics).toContain('SUMMARY:Late sync');
    expect(ics).toContain('DESCRIPTION:Moved room');
    expect(ics.split('BEGIN:VEVENT')).toHaveLength(4);
  });

  it('composes yearly BYMONTH+BYMONTHDAY with a RECURRENCE-ID override (#135)', () => {
    const item = createItem({ kind: 'task', title: 'Leap', start: '2024-02-29', allDay: true });
    item.recurrence = {
      freq: 'yearly',
      interval: 1,
      weekStartsOn: 1,
      byMonth: [2],
      byMonthDay: [29],
      exceptions: ['2028-02-29'],
      overrides: { '2025-02-28': { start: '2025-03-01' } },
    };
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('RRULE:FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29');
    expect(lines).toContain('EXDATE;VALUE=DATE:20280229');
    expect(lines).toContain('RECURRENCE-ID;VALUE=DATE:20250228');
    expect(lines).toContain('DTSTART;VALUE=DATE:20250301');
  });

  it('emits no RECURRENCE-ID when overrides are empty (byte-identical to Part A)', () => {
    expect(itemsToICS([timed({}, 'Plain weekly')])).not.toContain('RECURRENCE-ID');
  });

  it('composes yearly BYMONTH+BYMONTHDAY with EXDATE', () => {
    const item = createItem({ kind: 'task', title: 'Leap', start: '2024-02-29', allDay: true });
    item.recurrence = {
      freq: 'yearly',
      interval: 1,
      weekStartsOn: 1,
      byMonth: [2],
      byMonthDay: [29],
      exceptions: ['2028-02-29'],
      overrides: {},
    };
    const lines = itemsToICS([item]).split('\r\n');
    expect(lines).toContain('RRULE:FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29');
    expect(lines).toContain('EXDATE;VALUE=DATE:20280229');
  });

  const weeklyRule: RecurrenceRule = {
    freq: 'weekly',
    interval: 1,
    byWeekday: [1],
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
  };

  it('emits a bare date UNTIL for date-only starts', () => {
    expect(recurrenceToRRule({ ...weeklyRule, until: '2024-06-30' }, true)).toBe(
      'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20240630',
    );
  });

  it('emits a floating date-time UNTIL for timed starts', () => {
    expect(recurrenceToRRule({ ...weeklyRule, until: '2024-06-30' }, false)).toBe(
      'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20240630T235959',
    );
  });

  it('keeps the stored until day without a local-to-UTC shift', () => {
    for (const until of ['2024-01-01', '2024-06-30', '2024-12-31']) {
      expect(recurrenceToRRule({ ...weeklyRule, until }, false)).toBe(
        `FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=${until.split('-').join('')}T235959`,
      );
    }
  });

  it('requires the value-type argument at compile time', () => {
    expect(
      // @ts-expect-error dateOnlyStart is required so DTSTART and UNTIL cannot disagree
      recurrenceToRRule(weeklyRule),
    ).toBeTypeOf('string');
  });

  it('omits UNTIL entirely when the rule has none', () => {
    const expected = 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO';
    expect(recurrenceToRRule(weeklyRule, true)).toBe(expected);
    expect(recurrenceToRRule(weeklyRule, false)).toBe(expected);
  });

  it('keeps RRULE UNTIL matching the emitted DTSTART value type', () => {
    const allDay = createItem({
      kind: 'task',
      title: 'Water plants',
      start: '2024-05-06',
      allDay: true,
    });
    allDay.recurrence = { ...weeklyRule, until: '2024-06-30' };
    const timed = createItem({
      kind: 'event',
      title: 'Standup',
      start: '2024-05-06T09:00',
      allDay: false,
    });
    timed.recurrence = { ...weeklyRule, until: '2024-06-30' };

    const ics = itemsToICS([allDay, timed]);
    expect(ics).toContain('DTSTART;VALUE=DATE:20240506');
    expect(ics).toContain('DTSTART:20240506T090000');
    // Anchored on CRLF so a `UNTIL=20240630T235959Z` suffix cannot satisfy the date-only case.
    expect(ics).toContain('\r\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20240630\r\n');
    expect(ics).toContain('\r\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20240630T235959\r\n');
  });

  it('never emits COUNT and UNTIL in the same RRULE', () => {
    const rrule = recurrenceToRRule({ ...weeklyRule, count: 5, until: '2024-06-30' }, true);
    expect(rrule.match(/COUNT=|UNTIL=/g) ?? []).toHaveLength(1);
    // UNTIL is the tighter bound, so it is the one that survives.
    expect(rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20240630');
  });

  it('exports a count-limited split head with a single bound that round-trips', () => {
    const item = createItem({ kind: 'task', title: 'Standup', start: '2026-01-01', allDay: true });
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      count: 5,
      exceptions: [],
      overrides: {},
    };
    const { head, tail } = splitSeries(item, '2026-01-03', 'tail');

    const headRule = recurrenceToRRule(head.recurrence!, true);
    expect(headRule).toBe('FREQ=DAILY;INTERVAL=1;UNTIL=20260102');
    expect(headRule.match(/COUNT=|UNTIL=/g) ?? []).toHaveLength(1);
    expect(recurrenceToRRule(tail.recurrence!, true)).toBe('FREQ=DAILY;INTERVAL=1;COUNT=3');
  });

  const yr = (patch: Partial<RecurrenceRule> = {}): RecurrenceRule => ({
    freq: 'yearly',
    interval: 1,
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
    ...patch,
  });

  it('emits yearly BYMONTH and BYMONTHDAY for stored months/days', () => {
    expect(recurrenceToRRule(yr({ byMonth: [2], byMonthDay: [29] }), false)).toBe(
      'FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29',
    );
    expect(recurrenceToRRule(yr({ byMonth: [1, 7], byMonthDay: [31] }), false)).toBe(
      'FREQ=YEARLY;INTERVAL=1;BYMONTH=1,7;BYMONTHDAY=31',
    );
    expect(recurrenceToRRule(yr({ byMonth: [2], byMonthDay: [-1] }), false)).toBe(
      'FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=-1',
    );
    const item = createItem({ kind: 'task', title: 'Leap', start: '2024-02-29', allDay: true });
    item.recurrence = yr({ byMonth: [2], byMonthDay: [29] });
    expect(itemsToICS([item])).toContain('RRULE:FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29');
  });

  it('omits BYMONTHDAY/BYMONTH when unset and keeps interval 2 yearly bare', () => {
    expect(recurrenceToRRule(yr({ byMonth: [2] }), false)).toBe('FREQ=YEARLY;INTERVAL=1;BYMONTH=2');
    expect(recurrenceToRRule(yr({ interval: 2, byMonth: [2] }), false)).toBe(
      'FREQ=YEARLY;INTERVAL=2;BYMONTH=2',
    );
    expect(recurrenceToRRule(yr({ interval: 2 }), false)).toBe('FREQ=YEARLY;INTERVAL=2');
    expect(recurrenceToRRule(yr(), true)).toBe('FREQ=YEARLY;INTERVAL=1');
  });

  it('keeps monthly/daily/weekly RRULE strings unchanged alongside yearly', () => {
    const base = { weekStartsOn: 1 as const, exceptions: [], overrides: {} };
    expect(
      recurrenceToRRule({ ...base, freq: 'monthly', interval: 1, byMonthDay: [15] }, false),
    ).toBe('FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15');
    expect(
      recurrenceToRRule({ ...base, freq: 'monthly', interval: 3, byMonthDay: [-1] }, false),
    ).toBe('FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=-1');
    expect(recurrenceToRRule({ ...base, freq: 'daily', interval: 2 }, false)).toBe(
      'FREQ=DAILY;INTERVAL=2',
    );
    expect(recurrenceToRRule(weeklyRule, false)).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO');
  });

  it('pins Feb 29 yearly clamp semantics the exported rule relies on', () => {
    const item = createItem({ kind: 'task', title: 'Leap day', start: '2024-02-29', allDay: true });
    item.recurrence = yr({ byMonth: [2], byMonthDay: [29] });
    const keys = expandOccurrences(item, new Date(2024, 0, 1), new Date(2028, 11, 31)).map(
      (o) => o.occKey,
    );
    expect(keys).toEqual(['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
  });

  describe('RFC 5545 line folding', () => {
    const utf8 = new TextEncoder();
    const octets = (value: string): number => utf8.encode(value).length;
    const physicalLines = (ics: string): string[] => ics.split('\r\n');

    /** Collect `NAME:` plus its continuation lines, strip continuations' leading space. */
    const unfold = (ics: string, name: string): string => {
      const lines = physicalLines(ics);
      const start = lines.findIndex((line) => line.startsWith(`${name}:`));
      const collected: string[] = [];
      for (let i = start; i < lines.length; i += 1) {
        if (i > start && !lines[i].startsWith(' ')) break;
        collected.push(lines[i].slice(i === start ? 0 : 1));
      }
      return collected.join('');
    };

    it('folds a 200-character title and unfolds back byte-for-byte', () => {
      const title = 'Q'.repeat(200);
      const ics = itemsToICS([createItem({ kind: 'event', title, start: '2024-05-01T09:00' })]);

      expect(physicalLines(ics).filter((line) => line.startsWith(' ')).length).toBeGreaterThan(1);
      for (const line of physicalLines(ics)) {
        expect(octets(line)).toBeLessThanOrEqual(75);
      }
      expect(unfold(ics, 'SUMMARY')).toBe(`SUMMARY:${title}`);
    });

    it('folds multi-byte titles on octet boundaries without breaking characters', () => {
      const title = 'café 🎯 '.repeat(20);
      const ics = itemsToICS([
        createItem({ kind: 'event', title, notes: title, start: '2024-05-01T09:00' }),
      ]);
      const strict = new TextDecoder('utf-8', { fatal: true });

      for (const line of physicalLines(ics)) {
        expect(octets(line)).toBeLessThanOrEqual(75);
        expect(strict.decode(utf8.encode(line))).toBe(line);
      }
      const continuations = physicalLines(ics).filter((line) => line.startsWith(' '));
      expect(continuations.length).toBeGreaterThan(0);
      // Octet-based, not character-based: a filled continuation carries fewer
      // characters than the 75-char limit but still spans the octet budget.
      expect(continuations.some((line) => octets(line) === 75)).toBe(true);
      expect(continuations.every((line) => [...line].length < 75)).toBe(true);
      expect(unfold(ics, 'SUMMARY')).toBe(`SUMMARY:${title}`);
      expect(unfold(ics, 'DESCRIPTION')).toBe(`DESCRIPTION:${title}`);
    });

    it('leaves lines of 75 octets or fewer unfolded', () => {
      const exact = `SUMMARY:${'a'.repeat(67)}`;
      expect(octets(exact)).toBe(75);
      expect(foldLine(exact)).toEqual([exact]);
      expect(foldLine('')).toEqual(['']);

      const over = `SUMMARY:${'a'.repeat(68)}`;
      expect(octets(over)).toBe(76);
      expect(foldLine(over)).toEqual([exact, ' a']);
      for (const line of foldLine(over)) {
        expect(octets(line)).toBeLessThanOrEqual(75);
      }

      const short = itemsToICS([
        createItem({ kind: 'event', title: 'Short', start: '2024-05-01T09:00' }),
      ]);
      expect(short).toContain('SUMMARY:Short\r\n');
      expect(short).not.toContain('\r\n ');
    });
  });
});
