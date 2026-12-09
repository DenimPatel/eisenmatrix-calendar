import { afterAll, describe, expect, it } from 'vitest';
import { formatISODateTime } from '@/lib/date';
import { createItem } from './itemFactory';
import { expandOccurrences } from './recurrence';
import { reminderFireTime, upcomingReminders } from './reminders';

// The drift only manifests in a DST-observing zone, so pin the process to one (mirrors
// `recurrence.dst.test.ts`): Node reads `process.env.TZ` on each Date operation, and the
// original value is restored so this file cannot leak the zone into a shared worker.
const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = 'America/New_York';
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

function timedItem(start: string, offsetMinutes: number) {
  const item = createItem({ kind: 'event', title: 'DST', start, allDay: false });
  item.reminders = [{ id: 'r', offsetMinutes }];
  return item;
}

function occurrenceOf(item: ReturnType<typeof timedItem>, start: string) {
  const day = start.slice(0, 10);
  const [occ] = expandOccurrences(item, new Date(`${day}T00:00:00`), new Date(`${day}T23:59:59`));
  return occ;
}

describe('reminderFireTime whole-day offsets across DST', () => {
  it('fires a -1440 offset at the previous wall-clock time on spring-forward', () => {
    const item = timedItem('2026-03-08T09:00', -1440);
    const occ = occurrenceOf(item, '2026-03-08T09:00');
    const fireAt = reminderFireTime(occ, item.reminders[0]);
    expect(fireAt).toBe(new Date('2026-03-07T09:00').getTime());
    expect(formatISODateTime(new Date(fireAt as number))).toBe('2026-03-07T09:00');
  });

  it('fires a -1440 offset at the previous wall-clock time on fall-back', () => {
    const item = timedItem('2026-11-01T09:00', -1440);
    const occ = occurrenceOf(item, '2026-11-01T09:00');
    const fireAt = reminderFireTime(occ, item.reminders[0]);
    expect(fireAt).toBe(new Date('2026-10-31T09:00').getTime());
    expect(formatISODateTime(new Date(fireAt as number))).toBe('2026-10-31T09:00');
  });

  it('keeps the sub-day remainder on elapsed minutes after the wall-clock day shift', () => {
    // -1500 = -1 calendar day (wall-clock) + -60 elapsed minutes: Mar 7 09:00 EST - 1h.
    const item = timedItem('2026-03-08T09:00', -1500);
    const occ = occurrenceOf(item, '2026-03-08T09:00');
    expect(reminderFireTime(occ, item.reminders[0])).toBe(new Date('2026-03-07T08:00').getTime());
  });
});

describe('upcomingReminders window widening across DST', () => {
  it.each([
    ['2026-03-08T09:00', '2026-03-07T09:00'],
    ['2026-11-01T09:00', '2026-10-31T09:00'],
  ])('surfaces the %s occurrence for a window bracketing %s', (start, fire) => {
    const item = timedItem(start, -1440);
    const fireAt = new Date(fire).getTime();
    const result = upcomingReminders([item], new Date(fireAt - 60_000), new Date(fireAt + 60_000));
    expect(result.map((r) => r.fireAt)).toEqual([fireAt]);
  });
});
