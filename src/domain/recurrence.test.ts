import { describe, expect, it } from 'vitest';
import { addDays } from 'date-fns';
import {
  expandOccurrences,
  hasOccurrenceOnOrAfter,
  nextOccurrence,
  resolveOccurrenceStatus,
  resolveOccurrenceTitle,
  splitSeries,
} from './recurrence';
import { createItem } from './itemFactory';
import { formatISODate, parseLocalDate } from '@/lib/date';
import type { Item, RecurrenceRule } from '@/types';

function makeItem(start: string, rule?: Partial<RecurrenceRule> | null): Item {
  const item = createItem({ kind: 'task', title: 'Test', start, allDay: true });
  item.recurrence = rule
    ? {
        freq: 'daily',
        interval: 1,
        weekStartsOn: 1,
        exceptions: [],
        overrides: {},
        ...rule,
      }
    : null;
  return item;
}

function keys(item: Item, from: string, to: string): string[] {
  const f = new Date(`${from}T00:00:00`);
  const t = new Date(`${to}T23:59:59`);
  return expandOccurrences(item, f, t).map((o) => o.occKey);
}

function only(item: Item, occKey: string) {
  const day = new Date(`${occKey}T00:00:00`);
  const occ = expandOccurrences(item, day, day);
  expect(occ).toHaveLength(1);
  return occ[0];
}

describe('expandOccurrences', () => {
  it('returns a single occurrence for non-recurring items', () => {
    const item = makeItem('2024-01-15');
    expect(keys(item, '2024-01-01', '2024-01-31')).toEqual(['2024-01-15']);
    expect(keys(item, '2024-02-01', '2024-02-28')).toEqual([]);
  });

  it('handles daily intervals', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', interval: 2 });
    expect(keys(item, '2024-01-01', '2024-01-10')).toEqual([
      '2024-01-01',
      '2024-01-03',
      '2024-01-05',
      '2024-01-07',
      '2024-01-09',
    ]);
  });

  it('handles weekly byWeekday', () => {
    // 2024-01-01 is a Monday
    const item = makeItem('2024-01-01', { freq: 'weekly', byWeekday: [1, 3, 5] });
    expect(keys(item, '2024-01-01', '2024-01-07')).toEqual([
      '2024-01-01',
      '2024-01-03',
      '2024-01-05',
    ]);
  });

  it('clamps month-end instead of skipping short months', () => {
    const item = makeItem('2024-01-31', { freq: 'monthly', byMonthDay: [31] });
    expect(keys(item, '2024-02-01', '2024-02-29')).toEqual(['2024-02-29']);
    expect(keys(item, '2024-04-01', '2024-04-30')).toEqual(['2024-04-30']);
  });

  it('supports last-day-of-month', () => {
    const item = makeItem('2024-01-31', { freq: 'monthly', byMonthDay: [-1] });
    expect(keys(item, '2024-02-01', '2024-02-29')).toEqual(['2024-02-29']);
    expect(keys(item, '2024-04-01', '2024-04-30')).toEqual(['2024-04-30']);
  });

  it('respects count', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 3 });
    expect(keys(item, '2024-01-01', '2024-01-31')).toEqual([
      '2024-01-01',
      '2024-01-02',
      '2024-01-03',
    ]);
  });

  it('respects until', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', until: '2024-01-03' });
    expect(keys(item, '2024-01-01', '2024-01-31')).toEqual([
      '2024-01-01',
      '2024-01-02',
      '2024-01-03',
    ]);
  });

  it('skips exceptions', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', exceptions: ['2024-01-02'] });
    expect(keys(item, '2024-01-01', '2024-01-03')).toEqual(['2024-01-01', '2024-01-03']);
  });

  it('expands a weekly rule without weekStartsOn using the Monday default', () => {
    const item = makeItem('2024-01-01');
    item.recurrence = {
      freq: 'weekly',
      interval: 1,
      byWeekday: [1, 3],
      exceptions: [],
      overrides: {},
    } as unknown as RecurrenceRule;

    expect(keys(item, '2024-01-01', '2024-01-07')).toEqual(['2024-01-01', '2024-01-03']);
  });

  it('does not throw for a rule lacking exceptions and overrides', () => {
    const item = makeItem('2024-01-01');
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
    } as unknown as RecurrenceRule;

    expect(() => keys(item, '2024-01-01', '2024-01-03')).not.toThrow();
    expect(keys(item, '2024-01-01', '2024-01-03')).toEqual([
      '2024-01-01',
      '2024-01-02',
      '2024-01-03',
    ]);
  });

  it('never expands an unknown frequency as yearly', () => {
    const item = makeItem('2024-01-01');
    item.recurrence = {
      freq: 'hourly',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    } as unknown as RecurrenceRule;

    expect(keys(item, '2024-01-01', '2026-12-31')).toEqual([]);
  });

  it('applies overrides for a single occurrence', () => {
    const item = makeItem('2024-01-01', {
      freq: 'daily',
      overrides: { '2024-01-02': { start: '2024-01-02T09:00' } },
    });
    item.occurrences = { '2024-01-02': { status: 'done', completedAt: 7 } };
    const occ = only(item, '2024-01-02');
    expect(occ.start).toBe('2024-01-02T09:00');
    expect(occ.status).toBe('done');
    expect(occ.completedAt).toBe(7);
    expect(occ.isOverride).toBe(true);
  });

  it('keeps date keys stable across a DST boundary', () => {
    const item = makeItem('2024-03-08', { freq: 'daily' });
    expect(keys(item, '2024-03-08', '2024-03-12')).toEqual([
      '2024-03-08',
      '2024-03-09',
      '2024-03-10',
      '2024-03-11',
      '2024-03-12',
    ]);
  });

  it('preserves time-of-day on recurring timed items', () => {
    const item = createItem({
      kind: 'event',
      title: 'Standup',
      start: '2024-01-01T09:30',
      allDay: false,
    });
    item.recurrence = {
      freq: 'weekly',
      interval: 1,
      byWeekday: [1],
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };
    const occ = expandOccurrences(
      item,
      new Date('2024-01-08T00:00:00'),
      new Date('2024-01-08T23:59:59'),
    );
    expect(occ[0].start).toBe('2024-01-08T09:30');
    expect(occ[0].allDay).toBe(false);
  });

  it('uses per-occurrence state for recurring status', () => {
    const item = makeItem('2024-01-01', { freq: 'daily' });
    item.occurrences = { '2024-01-02': { status: 'done', completedAt: 123 } };
    const occ = expandOccurrences(
      item,
      new Date('2024-01-02T00:00:00'),
      new Date('2024-01-02T23:59:59'),
    );
    expect(occ[0].status).toBe('done');
    expect(occ[0].completedAt).toBe(123);
  });
});

describe('occurrence status resolution', () => {
  it('prefers the occurrence state over a stale override status', () => {
    const item = makeItem('2026-07-13', {
      freq: 'daily',
      overrides: { '2026-07-20': { status: 'doing' } },
    });
    item.occurrences = { '2026-07-20': { status: 'done', completedAt: 5 } };

    expect(resolveOccurrenceStatus(item, '2026-07-20')).toMatchObject({
      status: 'done',
      completedAt: 5,
    });
    expect(only(item, '2026-07-20').status).toBe('done');
  });

  it('honours a legacy override status only while the occurrence has no state', () => {
    const item = makeItem('2026-07-13', {
      freq: 'daily',
      overrides: { '2026-07-20': { status: 'done' } },
    });
    expect(resolveOccurrenceStatus(item, '2026-07-20').status).toBe('done');

    item.occurrences = { '2026-07-20': { status: 'todo', completedAt: null } };
    expect(resolveOccurrenceStatus(item, '2026-07-20').status).toBe('todo');
  });

  it('defaults a recurring occurrence with no state to todo, not the series status', () => {
    const item = makeItem('2026-07-13', { freq: 'daily' });
    item.status = 'done';
    expect(resolveOccurrenceStatus(item, '2026-07-20').status).toBe('todo');
  });

  it('reports an override when the occurrence carries one', () => {
    const item = makeItem('2026-07-13', {
      freq: 'daily',
      overrides: { '2026-07-20': { title: 'Moved' } },
    });
    expect(resolveOccurrenceStatus(item, '2026-07-20').isOverride).toBe(true);
    expect(resolveOccurrenceStatus(item, '2026-07-21').isOverride).toBe(false);
  });
});

describe('resolveOccurrenceTitle', () => {
  it('uses a retitle override for that occurrence only', () => {
    const item = makeItem('2026-07-13', {
      freq: 'weekly',
      overrides: { '2026-07-20': { title: 'Renamed' } },
    });
    expect(resolveOccurrenceTitle(item, '2026-07-20')).toBe('Renamed');
    expect(resolveOccurrenceTitle(item, '2026-07-27')).toBe('Test');
  });

  it('falls back to the series title with no override or no recurrence', () => {
    const recurring = makeItem('2026-07-13', { freq: 'weekly' });
    expect(resolveOccurrenceTitle(recurring, '2026-07-20')).toBe('Test');

    const single = makeItem('2026-07-13');
    expect(resolveOccurrenceTitle(single, '2026-07-13')).toBe('Test');
  });

  it('is what buildOccurrence resolves onto each occurrence', () => {
    const item = makeItem('2026-07-13', {
      freq: 'weekly',
      overrides: { '2026-07-20': { title: 'Renamed' } },
    });
    expect(only(item, '2026-07-20').title).toBe('Renamed');
    expect(only(item, '2026-07-27').title).toBe('Test');
  });
});

describe('occurrence ranges', () => {
  function allDaySeries(): Item {
    const item = createItem({
      kind: 'event',
      title: 'Conference',
      start: '2026-07-13',
      end: '2026-07-13',
      allDay: true,
    });
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };
    return item;
  }

  it('moves the end with a moved all-day occurrence', () => {
    const item = allDaySeries();
    item.recurrence!.overrides = { '2026-07-20': { start: '2026-07-15' } };

    // A wide window: the moved occurrence is no longer found on its candidate day.
    const occ = expandOccurrences(
      item,
      new Date('2026-07-13T00:00:00'),
      new Date('2026-07-20T23:59:59'),
    ).find((o) => o.occKey === '2026-07-20');
    expect(occ).toBeDefined();
    expect(occ!.start).toBe('2026-07-15');
    expect(occ!.end).toBe('2026-07-15');
    expect(parseLocalDate(occ!.end!)!.getTime()).toBeGreaterThanOrEqual(
      parseLocalDate(occ!.start!)!.getTime(),
    );
  });

  it('keeps the range valid when one occurrence is switched off all-day', () => {
    const item = allDaySeries();
    item.recurrence!.overrides = { '2026-07-20': { start: '2026-07-20T09:00', allDay: false } };

    const occ = only(item, '2026-07-20');
    expect(occ.allDay).toBe(false);
    expect(occ.start).toBe('2026-07-20T09:00');
    expect(parseLocalDate(occ.end!)!.getTime()).toBeGreaterThanOrEqual(
      parseLocalDate(occ.start)!.getTime(),
    );
    // Siblings keep their all-day single-day range.
    expect(only(item, '2026-07-21')).toMatchObject({
      start: '2026-07-21',
      end: '2026-07-21',
      allDay: true,
    });
  });

  it('discards an override end that precedes the occurrence start', () => {
    const item = createItem({
      kind: 'event',
      title: 'Sync',
      start: '2026-07-13T09:00',
      end: '2026-07-13T10:00',
      allDay: false,
    });
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: { '2026-07-20': { start: '2026-07-20T11:00', end: '2026-07-13' } },
    };

    const occ = only(item, '2026-07-20');
    expect(occ.start).toBe('2026-07-20T11:00');
    expect(occ.end).toBe('2026-07-20T12:00');
  });

  it('derives an end from midnight for a date-only start with a timed end', () => {
    const item = createItem({
      kind: 'event',
      title: 'Odd range',
      start: '2026-01-05',
      end: '2026-01-05T10:00',
      allDay: false,
    });
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: { '2026-01-06': { start: '2026-01-06T18:30' } },
    };

    // 10 h after the override start, matching the pre-DST real-elapsed behaviour.
    expect(only(item, '2026-01-06')).toMatchObject({
      start: '2026-01-06T18:30',
      end: '2026-01-07T04:30',
    });
  });

  it('never resolves a range that ends before it starts across a whole series', () => {
    const item = createItem({
      kind: 'event',
      title: 'Sync',
      start: '2026-07-13T09:00',
      end: '2026-07-13T09:00',
      allDay: false,
    });
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {
        '2026-07-15': { start: '2026-07-15', allDay: true },
        '2026-07-16': { start: '2026-07-16T09:00', allDay: false },
      },
    };

    const occs = expandOccurrences(
      item,
      new Date('2026-07-13T00:00:00'),
      new Date('2026-07-20T23:59:59'),
    );
    expect(occs).toHaveLength(8);
    for (const occ of occs) {
      expect(parseLocalDate(occ.end!)!.getTime()).toBeGreaterThanOrEqual(
        parseLocalDate(occ.start)!.getTime(),
      );
    }
  });
});

describe('moved occurrence destination-day window', () => {
  function expandOn(item: Item, day: string) {
    const d = new Date(`${day}T00:00:00`);
    return expandOccurrences(item, d, d);
  }

  it('finds an occurrence moved earlier on its destination day, not its candidate day', () => {
    const item = makeItem('2026-07-13', {
      freq: 'daily',
      overrides: { '2026-07-20': { start: '2026-07-15' } },
    });

    const dest = expandOn(item, '2026-07-15').find((o) => o.occKey === '2026-07-20');
    expect(dest).toBeDefined();
    expect(dest!.occKey).toBe('2026-07-20');
    expect(dest!.start).toBe('2026-07-15');
    expect(expandOn(item, '2026-07-20').map((o) => o.occKey)).not.toContain('2026-07-20');
    expect(expandOn(item, '2026-07-20')).toEqual([]);
  });

  it('finds an occurrence moved later on its destination day, not its candidate day', () => {
    const item = makeItem('2026-07-13', {
      freq: 'daily',
      overrides: { '2026-07-15': { start: '2026-07-20' } },
    });

    const dest = expandOn(item, '2026-07-20').find((o) => o.occKey === '2026-07-15');
    expect(dest).toBeDefined();
    expect(dest!.occKey).toBe('2026-07-15');
    expect(dest!.start).toBe('2026-07-20');
    expect(expandOn(item, '2026-07-15').map((o) => o.occKey)).not.toContain('2026-07-15');
    expect(expandOn(item, '2026-07-15')).toEqual([]);
  });

  it('keeps a skipped occurrence skipped even with a stale override start', () => {
    const item = makeItem('2026-07-13', {
      freq: 'daily',
      exceptions: ['2026-07-20'],
      overrides: { '2026-07-20': { start: '2026-07-15' } },
    });

    expect(expandOn(item, '2026-07-15').map((o) => o.occKey)).not.toContain('2026-07-20');
    expect(keys(item, '2026-07-13', '2026-07-21')).not.toContain('2026-07-20');
  });
});

describe('splitSeries', () => {
  const WIDE = { from: '2000-01-01', to: '2100-01-01' } as const;

  function split(item: Item, fromKey: string) {
    const { head, tail } = splitSeries(item, fromKey, 'tail');
    const headKeys = keys(head, WIDE.from, WIDE.to);
    const tailKeys = keys(tail, WIDE.from, WIDE.to);
    return { head, tail, headKeys, tailKeys, union: [...new Set([...headKeys, ...tailKeys])] };
  }

  it('keeps a count-limited series at its original total', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 10 });
    const { head, tail, headKeys, tailKeys, union } = split(item, '2024-01-04');

    expect(head.recurrence!.until).toBe('2024-01-03');
    expect(headKeys).toEqual(['2024-01-01', '2024-01-02', '2024-01-03']);
    expect(tail.recurrence!.count).toBe(7);
    expect(tailKeys).toHaveLength(7);
    expect(headKeys.length + tailKeys.length).toBe(item.recurrence!.count);
    expect(union).toEqual(keys(item, WIDE.from, WIDE.to));
  });

  it('counts only the occurrences a mid-period split actually consumes', () => {
    const item = makeItem('2024-01-01', { freq: 'weekly', byWeekday: [1, 3, 5], count: 10 });
    // 2024-01-04 is a Thursday: between the Wednesday and Friday occurrences.
    const { headKeys, tailKeys, tail, union } = split(item, '2024-01-04');

    expect(headKeys).toEqual(['2024-01-01', '2024-01-03']);
    expect(tail.recurrence!.count).toBe(8);
    expect(tailKeys[0]).toBe('2024-01-05');
    expect(headKeys.length + tailKeys.length).toBe(10);
    expect(union).toEqual(keys(item, WIDE.from, WIDE.to));
  });

  it('splits on a later occurrence of a multi-day monthly rule without over-counting', () => {
    const item = makeItem('2024-01-05', { freq: 'monthly', byMonthDay: [5, 20], count: 6 });
    const { headKeys, tailKeys, tail, union } = split(item, '2024-02-20');

    expect(headKeys).toEqual(['2024-01-05', '2024-01-20', '2024-02-05']);
    expect(tail.recurrence!.count).toBe(3);
    expect(tailKeys).toEqual(['2024-02-20', '2024-03-05', '2024-03-20']);
    expect(union).toEqual(keys(item, WIDE.from, WIDE.to));
  });

  it('leaves an uncounted series uncounted', () => {
    const item = makeItem('2024-01-01', { freq: 'daily' });
    const { head, tail, headKeys } = split(item, '2024-01-04');

    expect(head.recurrence!.until).toBe('2024-01-03');
    expect(tail.recurrence!.until).toBeNull();
    expect(tail.recurrence!.count).toBeUndefined();
    expect(headKeys).toEqual(['2024-01-01', '2024-01-02', '2024-01-03']);
    // Unbounded on both sides: the tail simply carries on from the split day.
    expect(keys(tail, '2024-01-01', '2024-01-06')).toEqual([
      '2024-01-04',
      '2024-01-05',
      '2024-01-06',
    ]);
    expect(keys(tail, '2024-01-01', '2024-01-06').concat(headKeys).sort()).toEqual([
      '2024-01-01',
      '2024-01-02',
      '2024-01-03',
      '2024-01-04',
      '2024-01-05',
      '2024-01-06',
    ]);
  });

  it('does not change what an until-bounded series generates', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 10, until: '2024-01-05' });
    const expected = keys(item, WIDE.from, WIDE.to);
    const { tail, headKeys, tailKeys, union } = split(item, '2024-01-04');

    expect(tail.recurrence!.until).toBe('2024-01-05');
    expect(headKeys).toEqual(['2024-01-01', '2024-01-02', '2024-01-03']);
    expect(tailKeys).toEqual(['2024-01-04', '2024-01-05']);
    expect(union).toEqual(expected);
  });

  it('leaves a count harmless when the original until ends before the split', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 10, until: '2024-01-03' });
    const expected = keys(item, WIDE.from, WIDE.to);
    const { head, tail, headKeys, tailKeys, union } = split(item, '2024-01-10');

    expect(head.recurrence!.until).toBe('2024-01-03');
    expect(tail.recurrence!.until).toBe('2024-01-03');
    expect(headKeys).toEqual(expected);
    expect(tailKeys).toEqual([]);
    expect(tail.recurrence!.count).toBeGreaterThanOrEqual(expected.length);
    expect(union).toEqual(expected);
  });

  it('moves the tail dates onto the split day, keeping the range and time-of-day', () => {
    const item = createItem({
      kind: 'event',
      title: 'Sync',
      start: '2024-01-01T09:00',
      end: '2024-01-01T10:30',
      allDay: false,
    });
    item.recurrence = {
      freq: 'weekly',
      interval: 1,
      byWeekday: [1],
      weekStartsOn: 1,
      count: 5,
      exceptions: [],
      overrides: {},
    };
    const { head, tail, union } = split(item, '2024-01-22');

    expect(tail.start).toBe('2024-01-22T09:00');
    expect(tail.end).toBe('2024-01-22T10:30');
    expect(head.start).toBe('2024-01-01T09:00');
    expect(head.end).toBe('2024-01-01T10:30');
    const occ = only(tail, '2024-01-22');
    expect(occ.start).toBe('2024-01-22T09:00');
    expect(occ.end).toBe('2024-01-22T10:30');
    expect(union).toEqual(keys(item, WIDE.from, WIDE.to));
  });

  it('keeps a skipped day consuming count, exactly as unsplit expansion does', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 4, exceptions: ['2024-01-02'] });
    item.occurrences = {
      '2024-01-01': { status: 'done', completedAt: 1 },
      '2024-01-04': { status: 'done', completedAt: 2 },
    };
    const { head, tail, headKeys, tailKeys, union } = split(item, '2024-01-04');

    expect(head.recurrence!.count).toBe(4);
    expect(head.recurrence!.exceptions).toEqual(['2024-01-02']);
    // The map is partitioned at the split: the head keeps only keys it can still expand, the
    // tail carries its own states unchanged.
    expect(head.occurrences).toEqual({ '2024-01-01': { status: 'done', completedAt: 1 } });
    expect(tail.id).toBe('tail');
    expect(tail.occurrences).toEqual({ '2024-01-04': { status: 'done', completedAt: 2 } });
    expect(tail.history).toEqual([]);
    expect(headKeys).toEqual(['2024-01-01', '2024-01-03']);
    expect(tail.recurrence!.count).toBe(1);
    expect(tailKeys).toEqual(['2024-01-04']);
    expect(union).toEqual(keys(item, WIDE.from, WIDE.to));
  });

  it('re-expands a split series to the same occurrence statuses as the original', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 6 });
    item.occurrences = {
      '2024-01-01': { status: 'done', completedAt: 1 },
      '2024-01-03': { status: 'cancelled', completedAt: null },
      '2024-01-04': { status: 'done', completedAt: 2 },
      '2024-01-06': { status: 'done', completedAt: 3 },
    };
    const { head, tail } = splitSeries(item, '2024-01-04', 'tail');
    const headKeys = keys(head, WIDE.from, WIDE.to);
    const statusAt = (key: string) =>
      headKeys.includes(key)
        ? resolveOccurrenceStatus(head, key).status
        : resolveOccurrenceStatus(tail, key).status;

    for (const key of keys(item, WIDE.from, WIDE.to)) {
      expect(statusAt(key)).toBe(resolveOccurrenceStatus(item, key).status);
    }
    expect(statusAt('2024-01-04')).toBe('done');
    expect(statusAt('2024-01-06')).toBe('done');
  });

  it('returns the item unsplit for a missing or unparseable split key', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 10 });
    for (const bad of ['', 'not-a-date']) {
      expect(splitSeries(item, bad, 'tail')).toEqual({ head: item, tail: item });
    }
    const single = makeItem('2024-01-01');
    expect(splitSeries(single, '2024-01-04', 'tail')).toEqual({ head: single, tail: single });
  });

  it('reads a count of zero as an empty series, not an unbounded one', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 0 });
    expect(keys(item, '2024-01-01', '2124-01-01')).toEqual([]);
    expect(expandOccurrences(item, new Date('2024-01-01'), new Date('2024-02-01'))).toEqual([]);
    expect(nextOccurrence(item, new Date('2024-01-01'), 365)).toBeNull();
  });

  it('produces no tail occurrences once the head has consumed the whole count', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 3 });
    const { head, tail, tailKeys } = split(item, '2024-01-04');

    expect(tail.recurrence!.count).toBe(0);
    expect(tailKeys).toEqual([]);
    expect(keys(tail, '2024-01-01', '2124-01-01')).toEqual([]);
    expect(keys(head, WIDE.from, WIDE.to)).toEqual(['2024-01-01', '2024-01-02', '2024-01-03']);
  });
});

describe('hasOccurrenceOnOrAfter', () => {
  it('is true from a mid-series key and at the last occurrence', () => {
    const item = makeItem('2024-01-01', { freq: 'daily', count: 3 });
    expect(hasOccurrenceOnOrAfter(item, '2024-01-01')).toBe(true);
    expect(hasOccurrenceOnOrAfter(item, '2024-01-02')).toBe(true);
    expect(hasOccurrenceOnOrAfter(item, '2024-01-03')).toBe(true);
  });

  it('is false past a consumed count or a passed until, and for a key off the grid', () => {
    const counted = makeItem('2024-01-01', { freq: 'daily', count: 3 });
    expect(hasOccurrenceOnOrAfter(counted, '2024-01-04')).toBe(false);
    const bounded = makeItem('2024-01-01', { freq: 'daily', until: '2024-01-03' });
    expect(hasOccurrenceOnOrAfter(bounded, '2024-01-10')).toBe(false);
    const weekly = makeItem('2024-01-01', { freq: 'weekly', byWeekday: [1], count: 10 });
    // 2024-01-03 is a Wednesday: no occurrence on that day, but later ones remain.
    expect(hasOccurrenceOnOrAfter(weekly, '2024-01-03')).toBe(true);
  });

  it('is true for an unbounded series and false for a recurrence-less row', () => {
    expect(hasOccurrenceOnOrAfter(makeItem('2024-01-01', { freq: 'daily' }), '2030-01-01')).toBe(
      true,
    );
    expect(hasOccurrenceOnOrAfter(makeItem('2024-01-01'), '2024-01-01')).toBe(false);
  });
});

/**
 * Daily jump equivalence: expanding a late window must equal filtering a
 * from-series-start expansion (steps = 0 there, i.e. the original walk) to
 * the window. `byWeekday` is ignored by the daily branch (weekly-only), so
 * subsets are varied to pin that it does not shift phase.
 */
describe('daily window jump equivalence', () => {
  const START = '2024-01-01'; // a Monday
  const baseDay = parseLocalDate(START)!;

  function keyAt(offsetDays: number): string {
    return formatISODate(addDays(baseDay, offsetDays));
  }

  function bruteForce(item: Item, offsets: number[], wideDays = 60) {
    const from = new Date(`${START}T00:00:00`);
    const to = addDays(from, wideDays);
    return expandOccurrences(item, from, to)
      .filter((o) => offsets.some((d) => o.occKey === keyAt(d)))
      .map((o) => ({ occKey: o.occKey, start: o.start, end: o.end }));
  }

  function jumped(item: Item, offsets: number[]) {
    return offsets.map((d) => {
      const day = addDays(baseDay, d);
      return expandOccurrences(item, day, day).map((o) => ({
        occKey: o.occKey,
        start: o.start,
        end: o.end,
      }));
    });
  }

  function tot(offset: number) {
    return { occKey: keyAt(offset), start: keyAt(offset), end: null };
  }

  const OFFSETS = [0, 1, 30, 31, 400, 730];
  const INTERVALS = [1, 2, 3, 7];
  const WEEKDAYS: Array<number[] | undefined> = [undefined, [1], [2, 4], [0, 6]];

  it('matches the walked expansion for intervals × byWeekday subsets × window offsets', () => {
    let checked = 0;
    for (const interval of INTERVALS) {
      for (const byWeekday of WEEKDAYS) {
        const item = makeItem(START, {
          freq: 'daily',
          interval,
          ...(byWeekday ? { byWeekday } : {}),
        });
        const expected = bruteForce(item, OFFSETS, 1000);
        const actual = jumped(item, OFFSETS).flat();
        expect(actual, `i${interval} byWeekday ${byWeekday}`).toEqual(expected);
        checked += expected.length;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('keeps count exact when the window starts mid-series and when count exhausts before it', () => {
    for (const interval of INTERVALS) {
      for (const count of [0, 1, 5, 35, 210]) {
        const item = makeItem(START, { freq: 'daily', interval, count });
        expect(jumped(item, [30, 400]), `i${interval} n${count}`).toEqual([
          bruteForce(item, [30], 1000),
          bruteForce(item, [400], 1000),
        ]);
      }
    }
  });

  it('keeps until exact and exceptions-in-skipped-region consuming count', () => {
    const untilItem = makeItem(START, {
      freq: 'daily',
      interval: 2,
      until: keyAt(400),
    });
    expect(jumped(untilItem, [399, 400, 401])).toEqual([
      bruteForce(untilItem, [399], 1000),
      bruteForce(untilItem, [400], 1000),
      [],
    ]);

    const excItem = makeItem(START, {
      freq: 'daily',
      interval: 1,
      count: 6,
      exceptions: [keyAt(2)],
    });
    // The skipped day consumes count: the series ends at offset 5, not 6.
    expect(jumped(excItem, [5, 6])).toEqual([[tot(5)], []]);
    expect(bruteForce(excItem, [0, 1, 3, 4, 5])).toEqual([tot(0), tot(1), tot(3), tot(4), tot(5)]);
  });

  it('keeps time-of-day, allDay and duration from the anchor after the jump', () => {
    const timed = createItem({
      kind: 'event',
      title: 'Standup',
      start: '2024-01-01T09:30',
      end: '2024-01-01T10:15',
      allDay: false,
    });
    timed.recurrence = {
      freq: 'daily',
      interval: 3,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };
    const occ = expandOccurrences(timed, addDays(baseDay, 400), addDays(baseDay, 402));
    expect(occ.map((o) => o.start)).toContain(`${keyAt(402)}T09:30`);
    for (const o of occ) {
      expect(o.start).toMatch(/T09:30$/);
      expect(o.end).toMatch(/T10:15$/);
      expect(o.allDay).toBe(false);
    }
  });

  it('finds a pre-window candidate moved into the window by an override', () => {
    const item = makeItem(START, {
      freq: 'daily',
      interval: 2,
      overrides: { [keyAt(30)]: { start: keyAt(400) } },
    });
    const occ = expandOccurrences(item, addDays(baseDay, 400), addDays(baseDay, 400));
    expect(occ.map((o) => o.occKey)).toContain(keyAt(30));
  });

  it('agrees with the walk on hasOccurrenceOnOrAfter for daily bounds', () => {
    const counted = makeItem(START, { freq: 'daily', interval: 3, count: 10 });
    expect(hasOccurrenceOnOrAfter(counted, keyAt(27))).toBe(true);
    expect(hasOccurrenceOnOrAfter(counted, keyAt(28))).toBe(false);
    const bounded = makeItem(START, { freq: 'daily', interval: 2, until: keyAt(400) });
    expect(hasOccurrenceOnOrAfter(bounded, keyAt(400))).toBe(true);
    expect(hasOccurrenceOnOrAfter(bounded, keyAt(401))).toBe(false);
  });

  it('expands a 20-year-old daily series in window time, not series age', () => {
    const oldItem = makeItem(START, { freq: 'daily', interval: 1 });
    const todayItem = makeItem(keyAt(7300), { freq: 'daily', interval: 1 });
    const day = addDays(baseDay, 7300);
    const oldResult = expandOccurrences(oldItem, day, day);
    const todayResult = expandOccurrences(todayItem, day, day);
    expect(oldResult.map((o) => o.occKey)).toEqual(todayResult.map((o) => o.occKey));

    const measure = (item: Item, from: Date) => {
      const t0 = performance.now();
      for (let i = 0; i < 200; i++) expandOccurrences(item, from, from);
      return performance.now() - t0;
    };
    const oldMs = measure(oldItem, day);
    const todayMs = measure(todayItem, day);
    // Not wall-clock-alone: loop-starts-at-jump guarantees O(window); ratio is a
    // coarse sanity bound with generous headroom for CI noise.
    expect(oldMs).toBeLessThan(Math.max(todayMs * 4, todayMs + 50));
  });
});

/**
 * Weekly jump equivalence: expanding a late window must equal filtering a
 * from-series-start expansion down to that window. The oracle (`oracle`) is a
 * genuinely independent walk: expand from the series start with a wide window
 * and filter by occKey >= windowStart. Mirrors the daily block above.
 */
describe('weekly window jump equivalence', () => {
  const START = '2024-01-01'; // a Monday
  const baseDay = parseLocalDate(START)!;

  function keyAt(offsetDays: number): string {
    return formatISODate(addDays(baseDay, offsetDays));
  }

  /** Independent oracle: wide from-start expansion filtered to >= windowStart. */
  function oracle(item: Item, windowStartKey: string, windowEndKey: string) {
    const from = new Date(`${START}T00:00:00`);
    const to = addDays(parseLocalDate(windowEndKey)!, 30);
    return expandOccurrences(item, from, to)
      .filter((o) => o.occKey >= windowStartKey && o.occKey <= windowEndKey)
      .map((o) => ({ occKey: o.occKey, start: o.start, end: o.end }));
  }

  function jumped(item: Item, fromKey: string, toKey: string) {
    const from = parseLocalDate(fromKey)!;
    const to = parseLocalDate(toKey)!;
    return expandOccurrences(item, from, to).map((o) => ({
      occKey: o.occKey,
      start: o.start,
      end: o.end,
    }));
  }

  const WEEK_OFFSETS = [0, 7, 7 * 52, 7 * 520, 201]; // incl. a mid-week (Sat) start
  const INTERVALS = [1, 2, 3];
  const WEEKDAY_SETS: Array<number[] | undefined> = [undefined, [1], [1, 3, 5], [0, 2, 4, 6]];

  it('matches the from-start walk for intervals × byWeekday × window offsets', () => {
    let checked = 0;
    for (const interval of INTERVALS) {
      for (const byWeekday of WEEKDAY_SETS) {
        const item = makeItem(START, {
          freq: 'weekly',
          interval,
          ...(byWeekday ? { byWeekday } : {}),
        });
        for (const off of WEEK_OFFSETS) {
          const fromKey = keyAt(off);
          const toKey = keyAt(off + 28);
          expect(jumped(item, fromKey, toKey), `i${interval} wd${byWeekday} off${off}`).toEqual(
            oracle(item, fromKey, toKey),
          );
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('stays in phase for weekStartsOn Sunday as well as Monday', () => {
    for (const weekStartsOn of [0, 1] as const) {
      const item = makeItem(START, {
        freq: 'weekly',
        interval: 2,
        byWeekday: [1, 5],
        weekStartsOn,
      });
      const fromKey = keyAt(7 * 30);
      const toKey = keyAt(7 * 34);
      expect(jumped(item, fromKey, toKey)).toEqual(oracle(item, fromKey, toKey));
    }
  });

  it('anchors the first partial week on the DTSTART weekday (Wed start, Mon/Wed/Fri)', () => {
    const item = makeItem('2024-01-03', {
      freq: 'weekly',
      interval: 1,
      byWeekday: [1, 3, 5],
    });
    // Window starting week 30: only Wed/Fri of that and later weeks appear; the first
    // week's Monday (2024-01-01) never existed because it precedes DTSTART.
    const fromKey = keyAt(7 * 29 - 2); // Monday of week 30 (offset 201)
    const toKey = keyAt(7 * 34);
    const result = jumped(item, fromKey, toKey);
    expect(result).toEqual(oracle(item, fromKey, toKey));
    expect(result.map((o) => o.occKey)).not.toContain('2024-01-01');
    expect(result.length).toBeGreaterThan(10);
  });

  it('keeps count exact when it exhausts before the window, and until inside the skip', () => {
    for (const interval of INTERVALS) {
      for (const count of [0, 1, 3, 10, 60, 100]) {
        const item = makeItem(START, { freq: 'weekly', interval, byWeekday: [1, 3], count });
        const fromKey = keyAt(7 * 52);
        const toKey = keyAt(7 * 56);
        expect(jumped(item, fromKey, toKey), `i${interval} n${count}`).toEqual(
          oracle(item, fromKey, toKey),
        );
        // Mid-week start: the count tally must not double-count the jump week.
        expect(jumped(item, '2024-07-20', '2024-08-10'), `i${interval} n${count}`).toEqual(
          oracle(item, '2024-07-20', '2024-08-10'),
        );
      }
    }
    const untilItem = makeItem(START, {
      freq: 'weekly',
      interval: 2,
      byWeekday: [1],
      until: keyAt(7 * 20),
    });
    expect(jumped(untilItem, keyAt(7 * 19), keyAt(7 * 21))).toEqual(
      oracle(untilItem, keyAt(7 * 19), keyAt(7 * 21)),
    );
    expect(jumped(untilItem, keyAt(7 * 21), keyAt(7 * 22))).toEqual([]);
  });

  it('lets exceptions in skipped weeks consume count slots', () => {
    const item = makeItem(START, {
      freq: 'weekly',
      interval: 1,
      byWeekday: [1],
      count: 6,
      exceptions: [keyAt(7 * 3)], // week-3 Monday is skipped but still consumes a slot
    });
    // Occurrences: weeks 0,1,2 emitted; week 3 excepted; weeks 4,5 emitted -> total 5.
    expect(jumped(item, keyAt(7 * 4), keyAt(7 * 6))).toEqual(
      oracle(item, keyAt(7 * 4), keyAt(7 * 6)),
    );
    expect(jumped(item, keyAt(7 * 6), keyAt(7 * 8))).toEqual([]);
  });

  it('finds a pre-window weekly candidate moved into the window by an override', () => {
    const item = makeItem(START, {
      freq: 'weekly',
      interval: 1,
      byWeekday: [3],
      overrides: { [keyAt(2)]: { start: keyAt(7 * 30) } },
    });
    const occ = expandOccurrences(item, addDays(baseDay, 7 * 30), addDays(baseDay, 7 * 30));
    expect(occ.map((o) => o.occKey)).toContain(keyAt(2));
  });

  it('agrees with the walk on hasOccurrenceOnOrAfter for weekly bounds', () => {
    const counted = makeItem(START, { freq: 'weekly', interval: 2, byWeekday: [1], count: 5 });
    // interval-2 Mondays: offsets 0, 14, 28, 42, 56 — count 5.
    expect(hasOccurrenceOnOrAfter(counted, keyAt(56))).toBe(true);
    expect(hasOccurrenceOnOrAfter(counted, keyAt(57))).toBe(false);
    const bounded = makeItem(START, {
      freq: 'weekly',
      interval: 1,
      byWeekday: [1],
      until: keyAt(7 * 10),
    });
    expect(hasOccurrenceOnOrAfter(bounded, keyAt(7 * 10))).toBe(true);
    expect(hasOccurrenceOnOrAfter(bounded, keyAt(7 * 10 + 1))).toBe(false);
    const midWeek = makeItem(START, { freq: 'weekly', interval: 1, byWeekday: [3, 5] });
    expect(hasOccurrenceOnOrAfter(midWeek, keyAt(7 * 30 + 2))).toBe(true);
    // Week order + until-before-DTSTART; `interval` defaults to 1 when omitted.
    const sunFirst = makeItem(START, { freq: 'weekly', byWeekday: [0, 1], until: '2024-07-29' });
    expect(hasOccurrenceOnOrAfter(sunFirst, '2024-07-29')).toBe(true);
    const preStart = makeItem('2024-01-03', {
      freq: 'weekly',
      byWeekday: [1, 3, 5],
      until: '2024-01-02',
    });
    expect(hasOccurrenceOnOrAfter(preStart, '2024-01-01')).toBe(false);
  });

  it('expands a 20-year-old weekly series in window time, not series age', () => {
    const oldItem = makeItem(START, { freq: 'weekly', interval: 1 });
    const todayItem = makeItem(keyAt(7 * 1040), { freq: 'weekly', interval: 1 });
    const day = addDays(baseDay, 7 * 1040);
    const oldResult = expandOccurrences(oldItem, day, addDays(day, 6));
    const todayResult = expandOccurrences(todayItem, day, addDays(day, 6));
    expect(oldResult.map((o) => o.occKey)).toEqual(todayResult.map((o) => o.occKey));

    const measure = (item: Item) => {
      const t0 = performance.now();
      for (let i = 0; i < 200; i++) expandOccurrences(item, day, addDays(day, 6));
      return performance.now() - t0;
    };
    const oldMs = measure(oldItem);
    const todayMs = measure(todayItem);
    // Structural guarantee: the generator starts at the jump week, so cost is O(window).
    // Generous smoke bound only — avoids CI flake while still catching a regression to a walk.
    expect(oldMs).toBeLessThan(Math.max(todayMs * 4, todayMs + 50));
    expect(oldMs / 200).toBeLessThan(200);
  });
});

/** Monthly/yearly jump equivalence (109-B): from-start oracle, same as the weekly block. Feb 29 yearly clamps to Feb 28 (see split suite below). */
describe('monthly/yearly window jump equivalence', () => {
  const map = (item: Item, f: string, t: string, start?: string) => {
    const rows = expandOccurrences(
      item,
      parseLocalDate(start ?? f)!,
      addDays(parseLocalDate(t)!, start ? 62 : 0),
    );
    // Window results include override-moved occurrences whose occKey lies outside [f,t].
    return (start ? rows.filter((o) => o.occKey >= f && o.occKey <= t) : rows).map((o) => ({
      occKey: o.occKey,
      start: o.start,
      end: o.end,
    }));
  };
  const eq = (item: Item, start: string, f: string, t: string, label: string) =>
    expect(map(item, f, t), label).toEqual(map(item, f, t, start));
  const addM = (key: string, months: number, day = 1) => {
    const d = parseLocalDate(key)!;
    return formatISODate(new Date(d.getFullYear(), d.getMonth() + months, day));
  };

  it('matches the from-start walk: monthly intervals × byMonthDay × offsets incl. mid-month', () => {
    for (const interval of [1, 2, 3]) {
      for (const byMonthDay of [[31], [-1], [15, 31]] as number[][]) {
        const item = makeItem('2024-01-31', { freq: 'monthly', interval, byMonthDay });
        for (const off of [0, 13, 120, 1]) {
          const f = off === 1 ? '2024-02-15' : addM('2024-01-31', off);
          eq(item, '2024-01-31', f, addM('2024-01-31', off + 14, 28), `m${interval}/${off}`);
        }
      }
    }
  });

  it('matches the walk: yearly intervals × byMonth/byMonthDay × offsets, Feb 29 clamping', () => {
    const yr = (y: number, m: number, d: number) => formatISODate(new Date(y, m, d));
    for (const interval of [1, 2]) {
      for (const [start, rule] of [
        ['2024-02-29', { freq: 'yearly', byMonth: [2], byMonthDay: [29] }],
        ['2024-01-31', { freq: 'yearly', byMonth: [1, 7], byMonthDay: [-1] }],
      ] as Array<[string, Partial<RecurrenceRule>]>) {
        const item = makeItem(start, { ...rule, interval });
        const y0 = parseLocalDate(start)!.getFullYear();
        for (const offY of [0, 5, 40]) {
          const win = [yr(y0 + offY, 0, 1), yr(y0 + offY + 2, 11, 31)] as const;
          eq(item, start, win[0], win[1], `y${interval}/${start}/${offY}`);
        }
        if (start === '2024-02-29' && interval === 1) {
          expect(map(item, '2025-02-01', '2025-02-28').map((o) => o.occKey)).toContain(
            '2025-02-28',
          );
          expect(map(item, '2025-03-01', '2025-03-31')).toEqual([]);
        }
      }
    }
  });

  it('keeps count exact (incl. mid-period, count 0) and until exact after the jump', () => {
    for (const interval of [1, 2, 3]) {
      for (const count of [0, 1, 3, 10, 60, 100]) {
        const item = makeItem('2024-01-31', {
          freq: 'monthly',
          interval,
          byMonthDay: [15, 31],
          count,
        });
        eq(item, '2024-01-31', '2034-01-01', '2034-06-30', `mc i${interval} n${count}`);
        eq(item, '2024-01-31', '2024-10-20', '2025-02-28', `mc-mid i${interval} n${count}`);
      }
    }
    const y29 = { freq: 'yearly', byMonth: [2], byMonthDay: [29] } as Partial<RecurrenceRule>;
    const mUntil = makeItem('2024-01-31', {
      freq: 'monthly',
      interval: 2,
      byMonthDay: [31],
      until: '2026-02-28',
    });
    eq(mUntil, '2024-01-31', '2026-01-01', '2026-04-30', 'm-until');
    expect(map(mUntil, '2026-03-01', '2026-12-31')).toEqual([]);
    const yCount = makeItem('2024-02-29', { ...y29, interval: 2, count: 10 });
    eq(yCount, '2024-02-29', '2060-01-01', '2065-12-31', 'y-count');
    eq(yCount, '2024-02-29', '2040-03-01', '2041-12-31', 'y-count-mid');
    const yUntil = makeItem('2024-02-29', { ...y29, until: '2030-02-28' });
    eq(yUntil, '2024-02-29', '2029-01-01', '2031-12-31', 'y-until');
    const preUntil = makeItem('2024-01-31', {
      freq: 'monthly',
      byMonthDay: [15, 31],
      until: '2024-01-15',
    });
    eq(preUntil, '2024-01-31', '2024-01-01', '2024-12-31', 'pre-until');
    // Exceptions in skipped months still consume count slots.
    const exc = makeItem('2024-01-31', {
      freq: 'monthly',
      byMonthDay: [31],
      count: 6,
      exceptions: ['2024-04-30'],
    });
    eq(exc, '2024-01-31', '2024-06-01', '2024-12-31', 'm-exc');
    expect(map(exc, '2025-01-01', '2025-12-31')).toEqual([]);
    const moved = makeItem('2024-01-31', {
      freq: 'monthly',
      byMonthDay: [31],
      overrides: { '2024-02-29': { start: '2034-01-15' } },
    });
    expect(map(moved, '2034-01-01', '2034-01-31').map((o) => o.occKey)).toContain('2024-02-29');
  });

  it('agrees on hasOccurrenceOnOrAfter: until in jump/next period, pre-DTSTART until', () => {
    const counted = makeItem('2024-01-31', {
      freq: 'monthly',
      interval: 2,
      byMonthDay: [31],
      count: 5,
    });
    expect(hasOccurrenceOnOrAfter(counted, '2024-09-30')).toBe(true); // count 5 lands here (clamped)
    expect(hasOccurrenceOnOrAfter(counted, '2024-10-01')).toBe(false);
    const bounded = makeItem('2024-01-31', {
      freq: 'monthly',
      byMonthDay: [15, 31],
      until: '2024-07-15',
    });
    expect(hasOccurrenceOnOrAfter(bounded, '2024-07-15')).toBe(true);
    expect(hasOccurrenceOnOrAfter(bounded, '2024-07-16')).toBe(false);
    const preStart = makeItem('2024-01-31', {
      freq: 'monthly',
      byMonthDay: [15, 31],
      until: '2024-01-20',
    });
    expect(hasOccurrenceOnOrAfter(preStart, '2024-01-01')).toBe(false);
    const yB = makeItem('2024-02-29', {
      freq: 'yearly',
      byMonth: [2],
      byMonthDay: [29],
      until: '2028-02-29',
    });
    expect(hasOccurrenceOnOrAfter(yB, '2028-02-29')).toBe(true);
    expect(hasOccurrenceOnOrAfter(yB, '2028-03-01')).toBe(false);
  });
  it('expands 40-year-old monthly and yearly series in window time, not series age', () => {
    const mOld = makeItem('2024-01-31', { freq: 'monthly', byMonthDay: [15, 31] });
    const yOld = makeItem('2024-02-29', { freq: 'yearly', byMonth: [2], byMonthDay: [29] });
    expect(map(mOld, '2064-01-01', '2064-01-31').map((o) => o.occKey)).toEqual([
      '2064-01-15',
      '2064-01-31',
    ]);
    expect(map(yOld, '2064-01-01', '2064-12-31').map((o) => o.occKey)).toEqual(['2064-02-29']);
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) {
      map(mOld, '2064-01-01', '2064-01-31');
      map(yOld, '2064-01-01', '2064-12-31');
    }
    expect((performance.now() - t0) / 200).toBeLessThan(200);
  });
});

describe('splitSeries keeps every occurrence on its original date', () => {
  const WIDE = { from: '2000-01-01', to: '2100-01-01' } as const;

  function seriesKeys(item: Item): string[] {
    return expandOccurrences(
      item,
      new Date(`${WIDE.from}T00:00:00`),
      new Date(`${WIDE.to}T23:59:59`),
    ).map((o) => o.occKey);
  }

  function makeItem(start: string, rule?: Partial<RecurrenceRule> | null): Item {
    const item = createItem({ kind: 'task', title: 'Test', start, allDay: true });
    item.recurrence = rule
      ? { freq: 'daily', interval: 1, weekStartsOn: 1, exceptions: [], overrides: {}, ...rule }
      : null;
    return item;
  }

  /** head ∪ tail, with a duplicate check: the two halves must never overlap. */
  function halves(item: Item, fromKey: string) {
    const { head, tail } = splitSeries(item, fromKey, 'tail');
    const headKeys = seriesKeys(head);
    const tailKeys = seriesKeys(tail);
    return { head, tail, headKeys, tailKeys, union: [...headKeys, ...tailKeys].sort() };
  }

  it('keeps a 31st-of-the-month series on the 31st when the split day is clamped', () => {
    const item = makeItem('2026-08-31', { freq: 'monthly', count: 10 });
    const { headKeys, tailKeys, tail, union } = halves(item, '2026-09-30');

    // The rule stores no `byMonthDay`, exactly as `RecurrenceEditor.baseRule()` produces.
    expect(item.recurrence!.byMonthDay).toBeUndefined();
    expect(tail.start).toBe('2026-09-30');
    expect(tailKeys).toEqual([
      '2026-09-30',
      '2026-10-31',
      '2026-11-30',
      '2026-12-31',
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
    ]);
    expect(headKeys).toEqual(['2026-08-31']);
    expect(union).toEqual(seriesKeys(item));
  });

  it('keeps a month-end series on the 31st when split mid-series on a clamped day', () => {
    const item = makeItem('2024-01-31', { freq: 'monthly', count: 10 });
    const { headKeys, tailKeys, union } = halves(item, '2024-02-29');

    expect(headKeys).toEqual(['2024-01-31']);
    expect(tailKeys).toEqual([
      '2024-02-29',
      '2024-03-31',
      '2024-04-30',
      '2024-05-31',
      '2024-06-30',
      '2024-07-31',
      '2024-08-31',
      '2024-09-30',
      '2024-10-31',
    ]);
    expect(union).toEqual(seriesKeys(item));
  });

  it('keeps a 29th/30th anchored monthly series on its own day', () => {
    for (const [start, day30Split] of [
      ['2023-01-30', '2023-02-28'],
      ['2024-01-30', '2024-02-29'],
      ['2023-01-29', '2023-02-28'],
    ] as const) {
      const item = makeItem(start, { freq: 'monthly', count: 6 });
      const { tailKeys, union } = halves(item, day30Split);
      expect(tailKeys[0]).toBe(day30Split);
      expect(union).toEqual(seriesKeys(item));
    }
  });

  it('keeps the leap day on a yearly series split at a non-leap occurrence', () => {
    const item = makeItem('2024-02-29', { freq: 'yearly', count: 6 });
    const { headKeys, tailKeys, union } = halves(item, '2025-02-28');

    expect(headKeys).toEqual(['2024-02-29']);
    expect(tailKeys).toEqual([
      '2025-02-28',
      '2026-02-28',
      '2027-02-28',
      '2028-02-29',
      '2029-02-28',
    ]);
    expect(union).toEqual(seriesKeys(item));
  });

  it('leaves an explicit month-end rule alone', () => {
    const item = makeItem('2024-01-31', { freq: 'monthly', byMonthDay: [-1], count: 8 });
    const { tailKeys, union } = halves(item, '2024-04-30');
    expect(tailKeys[0]).toBe('2024-04-30');
    expect(union).toEqual(seriesKeys(item));
  });

  /**
   * head ∪ tail must reproduce the unsplit key set exactly — no gaps, no duplicates and no
   * date drift — at every occurrence key the editor can offer as a split point.
   */
  it('reproduces the unsplit occurrence set exactly across the whole rule space', () => {
    const STARTS = ['2023-12-31', '2024-01-15', '2024-01-30', '2024-01-31', '2024-02-29'];
    const RULES: Array<Partial<RecurrenceRule>> = [
      { freq: 'daily' },
      { freq: 'weekly' },
      { freq: 'weekly', byWeekday: [1, 3, 5] },
      { freq: 'monthly' },
      { freq: 'monthly', byMonthDay: [5, 20] },
      { freq: 'monthly', byMonthDay: [-1] },
      { freq: 'yearly' },
      { freq: 'yearly', byMonth: [1, 7] },
      { freq: 'yearly', byMonth: [2], byMonthDay: [29] },
    ];
    const INTERVALS = [1, 2, 3];
    const COUNTS = [1, 2, 3, 5, 8, 12];
    let checked = 0;

    for (const start of STARTS) {
      for (const rule of RULES) {
        for (const interval of INTERVALS) {
          for (const count of COUNTS) {
            const item = makeItem(start, { ...rule, interval, count });
            const original = seriesKeys(item);
            for (const splitKey of original) {
              const { headKeys, tailKeys, union } = halves(item, splitKey);
              const where = `${start} ${rule.freq} i${interval} n${count} @${splitKey}`;
              expect(new Set([...headKeys, ...tailKeys]).size, where).toBe(
                headKeys.length + tailKeys.length,
              );
              expect(union, where).toEqual(original);
              expect(headKeys.length + tailKeys.length, where).toBe(count);
              checked++;
            }
          }
        }
      }
    }

    expect(checked).toBeGreaterThan(2000);
  });

  it('reproduces the unsplit occurrence set for timed series and skipped days', () => {
    const item = createItem({
      kind: 'event',
      title: 'Sync',
      start: '2024-01-31T09:00',
      end: '2024-01-31T10:30',
      allDay: false,
    });
    item.recurrence = {
      freq: 'monthly',
      interval: 1,
      weekStartsOn: 1,
      count: 8,
      exceptions: ['2024-04-30'],
      overrides: {},
    };
    const original = seriesKeys(item);

    for (const splitKey of original) {
      const { tail, union } = halves(item, splitKey);
      expect(tail.start, splitKey).toMatch(/T09:00$/);
      expect(tail.end, splitKey).toMatch(/T10:30$/);
      expect(union, splitKey).toEqual(original);
    }
    expect(original).not.toContain('2024-04-30');
  });
});
