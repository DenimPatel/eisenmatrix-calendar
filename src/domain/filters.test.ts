import { describe, expect, it } from 'vitest';
import { createItem } from './itemFactory';
import { countActiveFilters, matchesFilters } from './filters';
import type { Filters } from '@/store/useUiStore';
import type { Item } from '@/types';

const T = '2026-06-15';
const base: Filters = {
  search: '',
  kinds: [],
  statuses: [],
  priorities: [],
  listId: null,
  tags: [],
  datePreset: null,
};
const F = (p: Partial<Filters>): Filters => ({ ...base, ...p });
type Opts = Omit<Parameters<typeof createItem>[0], 'kind'> & { kind?: Item['kind'] };
const item = (p: Opts = {}): Item => createItem({ kind: 'task', ...p });
const weekly = (start: string): Item =>
  createItem({
    kind: 'task',
    title: 'W',
    start,
    recurrence: { freq: 'weekly', interval: 1, weekStartsOn: 1, exceptions: [], overrides: {} },
  });

describe('matchesFilters', () => {
  const dims: [string, Item, Filters, boolean][] = [
    ['kind all', item({ kind: 'note' }), F({}), true],
    ['kind ok', item({ kind: 'note' }), F({ kinds: ['note'] }), true],
    ['kind no', item({ kind: 'note' }), F({ kinds: ['task'] }), false],
    ['status ok', item({ status: 'doing' }), F({ statuses: ['doing'] }), true],
    ['status no', item({ status: 'doing' }), F({ statuses: ['todo'] }), false],
    ['prio urgency', item({ urgency: 'high' }), F({ priorities: ['high'] }), true],
    ['prio importance', item({ importance: 'high' }), F({ priorities: ['high'] }), true],
    ['prio low', item({}), F({ priorities: ['low'] }), true],
    ['prio no', item({ urgency: 'high' }), F({ priorities: ['low'] }), false],
    ['tag one', item({ tags: ['a', 'b'] }), F({ tags: ['a'] }), true],
    ['tag all', item({ tags: ['a'] }), F({ tags: ['a', 'b'] }), false],
    [
      'AND ok',
      item({ kind: 'note', tags: ['x'] }),
      F({ kinds: ['note'], statuses: ['todo'], tags: ['x'] }),
      true,
    ],
    [
      'AND fail',
      item({ kind: 'note', status: 'done' }),
      F({ kinds: ['note'], statuses: ['todo'] }),
      false,
    ],
  ];
  it.each(dims)('%s', (_n, itm, f, exp) => expect(matchesFilters(itm, f, undefined, T)).toBe(exp));

  const dates: [string, Item, Filters['datePreset'], string | undefined, boolean][] = [
    [
      'yest overdue',
      item({ start: '2026-06-14', dueAt: '2026-06-14' }),
      'overdue',
      undefined,
      true,
    ],
    [
      'yest done not overdue',
      item({ start: '2026-06-14', dueAt: '2026-06-14', status: 'done' }),
      'overdue',
      undefined,
      false,
    ],
    ['today', item({ start: T, dueAt: T }), 'today', undefined, true],
    ['+6 in week', item({ start: '2026-06-21', dueAt: '2026-06-21' }), 'week', undefined, true],
    ['+7 not week', item({ start: '2026-06-22', dueAt: '2026-06-22' }), 'week', undefined, false],
    ['yest not week', item({ start: '2026-06-14', dueAt: '2026-06-14' }), 'week', undefined, false],
    ['nodate ok', item({ start: null, dueAt: null }), 'nodate', undefined, true],
    ['nodate no', item({ start: T, dueAt: T }), 'nodate', undefined, false],
    ['overdue nodate false', item({ start: null, dueAt: null }), 'overdue', undefined, false],
    ['recur next not overdue', weekly('2026-06-01'), 'overdue', undefined, false],
    ['recur occ overdue', weekly('2026-06-01'), 'overdue', '2026-06-08', true],
    ['occKey today', item({ start: '2026-06-14', dueAt: '2026-06-14' }), 'today', T, true],
  ];
  it.each(dates)('%s', (_n, itm, preset, occ, exp) =>
    expect(matchesFilters(itm, F({ datePreset: preset }), occ, T)).toBe(exp),
  );
  it('counts active', () => {
    expect(countActiveFilters(F({}))).toBe(0);
    expect(
      countActiveFilters(
        F({ kinds: ['task'], statuses: ['todo', 'doing'], tags: ['a'], datePreset: 'week' }),
      ),
    ).toBe(5);
  });
});
