import { describe, expect, it } from 'vitest';
import {
  coerceItemShape,
  isKind,
  itemFieldErrors,
  validateItem,
  validateList,
} from './itemValidation';
import type { Item, RecurrenceRule } from '@/types';

function shapeRule(input: unknown): RecurrenceRule | null {
  const validated = validateItem({ id: 'ov', kind: 'task', title: 'T', recurrence: input });
  if (!validated.ok) throw new Error(validated.reason);
  return validated.shape.recurrence;
}

describe('itemValidation occurrence overrides', () => {
  it('drops an override whose start is present but non-string', () => {
    expect(shapeRule({ freq: 'weekly', overrides: { k: { start: 5 } } })?.overrides).toEqual({});
  });

  it('drops an override whose end is present but non-string and non-null', () => {
    expect(shapeRule({ freq: 'weekly', overrides: { k: { end: 5 } } })?.overrides).toEqual({});
  });

  it('keeps an override whose end is explicitly null', () => {
    expect(shapeRule({ freq: 'weekly', overrides: { k: { end: null } } })?.overrides).toEqual({
      k: { end: null },
    });
  });

  it('drops an override with a non-boolean allDay', () => {
    expect(shapeRule({ freq: 'weekly', overrides: { k: { allDay: 'yes' } } })?.overrides).toEqual(
      {},
    );
  });

  it('drops an override with a non-string title or notes', () => {
    expect(shapeRule({ freq: 'weekly', overrides: { a: { title: 7 } } })?.overrides).toEqual({});
    expect(shapeRule({ freq: 'weekly', overrides: { b: { notes: [] } } })?.overrides).toEqual({});
  });

  it('drops an override with an unknown status', () => {
    expect(shapeRule({ freq: 'weekly', overrides: { k: { status: 'nope' } } })?.overrides).toEqual(
      {},
    );
  });

  it('keeps every valid field and drops unknown ones', () => {
    expect(
      shapeRule({
        freq: 'weekly',
        overrides: {
          k: {
            start: '2026-03-09',
            end: '2026-03-09T10:00',
            allDay: false,
            title: 'Moved',
            notes: 'note',
            status: 'doing',
            bogus: true,
          },
        },
      })?.overrides,
    ).toEqual({
      k: {
        start: '2026-03-09',
        end: '2026-03-09T10:00',
        allDay: false,
        title: 'Moved',
        notes: 'note',
        status: 'doing',
      },
    });
  });

  it('drops a non-object override entry and a non-object overrides map', () => {
    expect(shapeRule({ freq: 'weekly', overrides: { k: 5 } })?.overrides).toEqual({});
    expect(shapeRule({ freq: 'weekly', overrides: [1] })?.overrides).toEqual({});
    expect(coerceItemShape({ recurrence: { freq: 'weekly' } }).recurrence?.overrides).toEqual({});
  });
});

describe('itemValidation nested fields', () => {
  const shapeOf = (input: unknown) => coerceItemShape(input);

  describe('reminders', () => {
    it('keeps finite trigger fields and drops unknown fields', () => {
      const shape = shapeOf({
        reminders: [
          { id: 'r1', offsetMinutes: -10, label: 'soon', bogus: true },
          { id: 'r2', timeOfDay: '18:30' },
          { id: 'r3', absolute: 1765123200000 },
        ],
      });
      expect(shape.reminders).toEqual([
        { id: 'r1', offsetMinutes: -10, label: 'soon' },
        { id: 'r2', timeOfDay: '18:30' },
        { id: 'r3', absolute: 1765123200000 },
      ]);
    });

    it('drops entries whose trigger fields carry the wrong type', () => {
      const shape = shapeOf({
        reminders: [
          { id: 'r1', offsetMinutes: 'soon' },
          { id: 'r2', absolute: 'tomorrow' },
          { id: 'r3', offsetMinutes: Number.NaN },
          { id: 'r4', absolute: Number.POSITIVE_INFINITY },
          { id: 'r5', label: 'no trigger' },
          'not an object',
          null,
        ],
      });
      expect(shape.reminders).toEqual([]);
    });

    it('keeps only the valid trigger fields of a mixed entry', () => {
      const shape = shapeOf({
        reminders: [{ id: 'r1', offsetMinutes: 'soon', timeOfDay: '09:00', absolute: 'x' }],
      });
      expect(shape.reminders).toEqual([{ id: 'r1', timeOfDay: '09:00' }]);
    });

    it('rejects malformed timeOfDay values', () => {
      for (const timeOfDay of ['25:99', '9:00', '18:60', 'noon', 1830]) {
        expect(shapeOf({ reminders: [{ id: 'r1', timeOfDay }] }).reminders).toEqual([]);
      }
      expect(shapeOf({ reminders: [{ id: 'r1', timeOfDay: '00:00' }] }).reminders).toEqual([
        { id: 'r1', timeOfDay: '00:00' },
      ]);
      expect(shapeOf({ reminders: [{ id: 'r1', timeOfDay: '23:59' }] }).reminders).toEqual([
        { id: 'r1', timeOfDay: '23:59' },
      ]);
    });

    it('mints an id for a reminder that arrives without one', () => {
      const shape = shapeOf({ reminders: [{ offsetMinutes: 5 }] });
      expect(shape.reminders).toHaveLength(1);
      expect(typeof shape.reminders[0].id).toBe('string');
      expect(shape.reminders[0].id.trim()).not.toBe('');
      expect(shape.reminders[0].offsetMinutes).toBe(5);
    });

    it('drops a non-string label', () => {
      const shape = shapeOf({ reminders: [{ id: 'r1', offsetMinutes: 5, label: 42 }] });
      expect(shape.reminders).toEqual([{ id: 'r1', offsetMinutes: 5 }]);
    });

    it('returns an empty array for a non-array reminders value', () => {
      expect(shapeOf({ reminders: { id: 'r1' } }).reminders).toEqual([]);
      expect(shapeOf({}).reminders).toEqual([]);
    });
  });

  describe('checklist', () => {
    it('keeps valid entries and drops unknown fields', () => {
      const shape = shapeOf({
        checklist: [
          { id: 'c1', text: 'Draft', done: true, bogus: 1 },
          { id: 'c2', text: 'Review', done: false },
        ],
      });
      expect(shape.checklist).toEqual([
        { id: 'c1', text: 'Draft', done: true },
        { id: 'c2', text: 'Review', done: false },
      ]);
    });

    it('coerces a non-boolean done to false', () => {
      const shape = shapeOf({
        checklist: [
          { id: 'c1', text: 'a', done: 'yes' },
          { id: 'c2', text: 'b', done: 1 },
          { id: 'c3', text: 'c' },
        ],
      });
      expect(shape.checklist).toEqual([
        { id: 'c1', text: 'a', done: false },
        { id: 'c2', text: 'b', done: false },
        { id: 'c3', text: 'c', done: false },
      ]);
    });

    it('drops entries without a string text or a non-empty string id', () => {
      const shape = shapeOf({
        checklist: [
          { id: 'c1' },
          { id: 'c2', text: 42 },
          { text: 'no id' },
          { id: '', text: 'blank id' },
          { id: '   ', text: 'blank id' },
          { id: 7, text: 'numeric id' },
          'not an object',
          null,
        ],
      });
      expect(shape.checklist).toEqual([]);
    });

    it('returns an empty array for a non-array checklist value', () => {
      expect(shapeOf({ checklist: { id: 'c1' } }).checklist).toEqual([]);
      expect(shapeOf({}).checklist).toEqual([]);
    });
  });

  describe('occurrences', () => {
    it('keeps valid states and drops unknown fields', () => {
      const shape = shapeOf({
        occurrences: {
          '2026-01-01': { status: 'done', completedAt: 123, notes: 'n', bogus: true },
          '2026-01-02': { status: 'todo', completedAt: null },
        },
      });
      expect(shape.occurrences).toEqual({
        '2026-01-01': { status: 'done', completedAt: 123, notes: 'n' },
        '2026-01-02': { status: 'todo', completedAt: null },
      });
    });

    it('drops entries with an unknown status or a non-object entry', () => {
      const shape = shapeOf({
        occurrences: {
          '2026-01-01': { status: 'bogus' },
          '2026-01-02': { status: 'DONE' },
          '2026-01-03': 'done',
          '2026-01-04': null,
        },
      });
      expect(shape.occurrences).toEqual({});
    });

    it('coerces a non-finite completedAt to null and drops a non-string notes', () => {
      const shape = shapeOf({
        occurrences: {
          '2026-01-01': { status: 'done', completedAt: 'yesterday', notes: 42 },
          '2026-01-02': { status: 'done', completedAt: Number.NaN },
        },
      });
      expect(shape.occurrences).toEqual({
        '2026-01-01': { status: 'done', completedAt: null },
        '2026-01-02': { status: 'done', completedAt: null },
      });
    });

    it('returns an empty map for a non-object occurrences value', () => {
      expect(shapeOf({ occurrences: [1] }).occurrences).toEqual({});
      expect(shapeOf({}).occurrences).toEqual({});
    });
  });

  it('coerces the hostile import row from the issue at the seam', () => {
    const shape = shapeOf({
      reminders: [{ offsetMinutes: 'soon' }],
      occurrences: { '2026-01-01': { status: 'bogus' } },
    });
    expect(shape.reminders).toEqual([]);
    expect(shape.occurrences).toEqual({});
  });
});

describe('itemFieldErrors', () => {
  it('flags a blank title and an end before start, and allows equal or missing ends', () => {
    expect(itemFieldErrors({ title: '  ', start: '2026-07-20', end: '2026-07-19' })).toEqual({
      title: 'Title is required.',
      end: 'End must be on or after start.',
    });
    expect(
      itemFieldErrors({ title: 'T', start: '2026-07-20T09:00', end: '2026-07-20T09:00' }),
    ).toEqual({});
    expect(itemFieldErrors({ title: 'T', start: '2026-07-20', end: null })).toEqual({});
  });
});

describe('validateList', () => {
  const valid = {
    id: 'l1',
    name: 'Groceries',
    kind: 'shopping',
    color: '#112233',
    icon: 'cart',
    order: 4,
    archivedAt: 123,
    createdAt: 10,
    updatedAt: 20,
  };

  it.each([
    ['a non-object row', null],
    ['a numeric row', 5],
    ['an array row', [valid]],
    ['a missing id', { name: 'Ok' }],
    ['an empty id', { ...valid, id: '' }],
    ['a blank id', { ...valid, id: '   ' }],
    ['a non-string id', { ...valid, id: 123 }],
    ['a missing name', { id: 'l1' }],
    ['a non-string name', { ...valid, name: 12345 }],
    ['a name that is empty after trim', { ...valid, name: '   ' }],
    ['a name over 120 chars', { ...valid, name: 'x'.repeat(121) }],
  ])('rejects %s', (_label, row) => {
    expect(validateList(row).ok).toBe(false);
  });

  it('accepts a 120-char name, stores the trimmed name, and drops unknown keys', () => {
    const name = 'x'.repeat(120);
    const shape = shapeOf({ ...valid, name: `  ${name}  `, bogus: true, nested: { deep: [1] } });
    expect(shape.name).toBe(name);
    expect(Object.keys(shape).sort()).toEqual(Object.keys(valid).sort());
    expect(shapeOf(valid)).toEqual(valid);
  });

  const shapeOf = (row: unknown) => {
    const validated = validateList(row);
    if (!validated.ok) throw new Error(validated.reason);
    return validated.shape;
  };

  it('falls back to project for an invalid kind and keeps valid kinds', () => {
    for (const kind of ['bogus', undefined, 5])
      expect(shapeOf({ ...valid, kind }).kind).toBe('project');
    for (const kind of ['project', 'shopping', 'area'] as const)
      expect(shapeOf({ ...valid, kind }).kind).toBe(kind);
  });

  it('falls back to accent for invalid colors and keeps valid colors', () => {
    for (const color of [{}, 42, 'bogus', '', '#12345', '#gggggg'])
      expect(shapeOf({ ...valid, color }).color).toBe('accent');
    for (const color of ['#00FFaa', 'accent', 'q1', 'q2', 'q3', 'q4'])
      expect(shapeOf({ ...valid, color }).color).toBe(color);
  });

  it('falls back to list for a non-string icon and keeps a string icon', () => {
    for (const icon of [42, {}, null, undefined])
      expect(shapeOf({ ...valid, icon }).icon).toBe('list');
    expect(shapeOf({ ...valid, icon: 'star' }).icon).toBe('star');
  });

  it('coerces numeric fields: order, timestamps, and archivedAt', () => {
    for (const order of ['first', Number.NaN, Number.POSITIVE_INFINITY, null])
      expect(shapeOf({ ...valid, order }).order).toBe(0);
    expect(shapeOf({ ...valid, order: -2 }).order).toBe(-2);
    const before = Date.now();
    const stamped = shapeOf({ ...valid, createdAt: 'then', updatedAt: Number.NaN });
    const after = Date.now();
    for (const ts of [stamped.createdAt, stamped.updatedAt]) {
      expect(ts).toBeGreaterThanOrEqual(before);
      expect(ts).toBeLessThanOrEqual(after);
    }
    for (const archivedAt of ['never', {}, undefined, Number.NaN])
      expect(shapeOf({ ...valid, archivedAt }).archivedAt).toBeNull();
    for (const archivedAt of [456, null])
      expect(shapeOf({ ...valid, archivedAt }).archivedAt).toBe(archivedAt);
  });
});

describe('isKind', () => {
  const base = {
    title: 'T',
    notes: '',
    status: 'todo' as const,
    urgency: 'low' as const,
    importance: 'low' as const,
    start: null,
    end: null,
    allDay: false,
    dueAt: null,
    recurrence: null,
    tags: [],
    listId: null,
    parentId: null,
    order: 0,
    reminders: [],
    checklist: [],
    createdAt: 0,
    updatedAt: 0,
    completedAt: null,
    archivedAt: null,
    history: [],
    occurrences: {},
  };
  const note: Item = { ...base, id: 'n1', kind: 'note', data: { pinned: true } };
  const task: Item = { ...base, id: 't1', kind: 'task', data: {} };
  const items: Item[] = [note, task];

  it('matches an item of the requested kind', () => {
    expect(isKind('note')(note)).toBe(true);
    expect(isKind('task')(task)).toBe(true);
  });

  it('rejects an item of another kind', () => {
    expect(isKind('note')(task)).toBe(false);
    expect(isKind('bill')(note)).toBe(false);
  });

  it('narrows a filter to the requested kind', () => {
    const notes = items.filter(isKind('note'));
    expect(notes.map((n) => n.id)).toEqual(['n1']);
    // `data` is typed as NoteData without a cast.
    expect(notes[0].data.pinned).toBe(true);
  });
});
