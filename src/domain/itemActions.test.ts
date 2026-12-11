import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/db/schema';
import { itemRepo, reminderLogRepo, type ItemPatch } from '@/db/repository';
import { UNDO_TOAST_DURATION_MS, useUiStore } from '@/store/useUiStore';
import { createItem, normalizeItem } from './itemFactory';
import {
  addShoppingItem,
  adjustNumericGoalCurrent,
  archiveItem,
  archiveItems,
  cloneItem,
  completeItems,
  createItemPersisted,
  createItemsPersisted,
  deleteItem,
  deleteItems,
  moveItemToList,
  moveItems,
  patchItem,
  pruneItemReminders,
  recordBillPayment,
  rescheduleToDay,
  restoreItems,
  restHabitOccurrences,
  saveItem,
  setNumericGoalCurrent,
  setStatus,
  skipOccurrence,
  todayOccKey,
  toggleDone,
  toggleHabitOccurrence,
  toggleHabitOccurrenceOn,
  updateOccurrence,
  updateRecurring,
} from './itemActions';
import { expandOccurrences, resolveOccurrenceStatus } from './recurrence';
import { upcomingReminders } from './reminders';
import { habitStreak } from './stats';
import { dateKeyOf, formatISODate, parseLocalDate } from '@/lib/date';
import { QUOTA_MESSAGE, resetQuotaNotifications } from '@/lib/quota';
import { addDays } from 'date-fns';
import {
  MAX_HISTORY,
  type BillItem,
  type HabitItem,
  type Item,
  type Occurrence,
  type RecurrenceRule,
  type Reminder,
  type ShoppingItem,
  type TaskItem,
} from '@/types';

function task(id: string, title: string, parentId: string | null = null): Item {
  return normalizeItem({ ...createItem({ kind: 'task', title }), id, parentId });
}

function habit(id: string, start: string): HabitItem {
  const item = normalizeItem({
    ...createItem({ kind: 'habit', title: 'Read', start }),
    id,
  }) as HabitItem;
  item.recurrence = {
    freq: 'daily',
    interval: 1,
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
  };
  return item;
}

function dayOffset(days: number): string {
  return formatISODate(addDays(new Date(), days));
}

async function storedHabit(id: string): Promise<HabitItem> {
  return (await itemRepo.get(id)) as HabitItem;
}

function relationships(items: Item[]): Array<[string, string | null]> {
  return items
    .map((i) => [i.id, i.parentId] as [string, string | null])
    .sort((a, b) => a[0].localeCompare(b[0]));
}

function weeklyTask(id: string): TaskItem {
  const item = normalizeItem({
    ...createItem({
      kind: 'task',
      title: 'Standup',
      notes: 'base notes',
      start: '2026-07-13T09:00',
      end: '2026-07-13T10:00',
      allDay: false,
      tags: ['work'],
      reminders: [{ id: 'r1', offsetMinutes: -10 }],
    }),
    id,
  }) as TaskItem;
  item.data = { estimateMinutes: 15 };
  item.recurrence = {
    freq: 'weekly',
    interval: 1,
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
  };
  return item;
}

function weeklyBill(id: string): BillItem {
  const item = normalizeItem({
    ...createItem({
      kind: 'bill',
      title: 'Rent',
      start: '2026-07-13',
      data: { amount: 100, currency: 'USD', payee: 'Landlord' },
    }),
    id,
  }) as BillItem;
  item.recurrence = {
    freq: 'weekly',
    interval: 1,
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
  };
  return item;
}

/** Everything but the recurrence rule, the occurrence states and `patchItem`'s bookkeeping. */
function seriesOf(item: Item) {
  const {
    recurrence: _rule,
    occurrences: _occurrences,
    history: _history,
    updatedAt: _updatedAt,
    ...rest
  } = item;
  return rest;
}

/** What a card for this occurrence would show. */
function displayed(occ: Occurrence) {
  return {
    title: occ.item.title,
    notes: occ.item.notes,
    start: occ.start,
    end: occ.end,
    allDay: occ.allDay,
    status: occ.status,
  };
}

function occurrenceAt(item: Item, occKey: string): Occurrence {
  const date = new Date(`${occKey}T00:00:00`);
  // A moved occurrence is in window on its effective day, so cover both days and
  // look it up by its (candidate) occKey.
  const overrideStart = item.recurrence?.overrides?.[occKey]?.start;
  const overrideDay = overrideStart ? parseLocalDate(dateKeyOf(overrideStart)) : null;
  const from = overrideDay && overrideDay < date ? overrideDay : date;
  const to = overrideDay && overrideDay > date ? overrideDay : date;
  return expandOccurrences(item, from, to).find((occ) => occ.occKey === occKey) as Occurrence;
}

beforeEach(async () => {
  await db.items.clear();
  useUiStore.getState().clearUndo();
  useUiStore.setState({ toasts: [] });
  resetQuotaNotifications();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.delete();
});

describe('saveItem', () => {
  it('pushes a single create entry whose undo removes the new row', async () => {
    useUiStore.getState().pushUndo({ label: 'Prior', run: () => {} });
    const created = createItem({ kind: 'task', title: 'New task' });
    await saveItem(created);
    const stack = useUiStore.getState().undoStack;
    expect(stack).toHaveLength(2);
    expect(stack[1].label).toBe('Create “New task”');

    expect(await itemRepo.get(created.id)).toBeDefined();
    expect(await useUiStore.getState().undo()).toBe(true);

    expect(await itemRepo.get(created.id)).toBeUndefined();
    const remaining = useUiStore.getState().undoStack;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].label).toBe('Prior');
  });

  it('removes the subtasks saved before the parent on undo, leaving unrelated rows', async () => {
    const parent = createItem({ kind: 'task', title: 'Parent' });
    await createItemsPersisted([task('child', 'Child', parent.id)]);
    await itemRepo.createMany([
      task('other', 'Unrelated'),
      task('other-child', 'Other child', 'other'),
    ]);

    await saveItem(parent);
    expect(useUiStore.getState().undoStack.map((entry) => entry.label)).toEqual([
      'Create 1 items',
      'Create “Parent”',
    ]);

    expect(await useUiStore.getState().undo()).toBe(true);

    expect(await itemRepo.get(parent.id)).toBeUndefined();
    const remaining = await itemRepo.all();
    expect(remaining.map((item) => item.id).sort()).toEqual(['other', 'other-child']);
    expect(remaining.some((item) => item.parentId === parent.id)).toBe(false);
  });

  it('keeps the create entry when silent and suppresses only the toast', async () => {
    const created = createItem({ kind: 'task', title: 'Quiet task' });
    await saveItem(created, { silent: true });
    expect(useUiStore.getState().undoStack.map((entry) => entry.label)).toEqual([
      'Create “Quiet task”',
    ]);
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('pushes one edit entry, not a second create entry, when the item exists', async () => {
    const item = createItem({ kind: 'task', title: 'Existing' });
    await itemRepo.create(item);
    await saveItem({ ...item, title: 'Renamed' });
    expect(useUiStore.getState().undoStack.map((entry) => entry.label)).toEqual(['Edit “Renamed”']);
  });

  it('accumulates one history entry per changed edit and undoes them newest-first', async () => {
    const created = createItem({ kind: 'task', title: 'Draft', notes: 'base' });
    await saveItem(created);

    const first = { ...created, title: 'First', notes: 'one' };
    await saveItem(first);
    await saveItem({ ...first, title: 'Second' });

    const edited = (await itemRepo.get(created.id))!;
    expect(edited.history.map((entry) => [entry.field, entry.oldValue, entry.newValue])).toEqual([
      ['Title', 'Draft', 'First'],
      ['Notes', 'base', 'one'],
      ['Title', 'First', 'Second'],
    ]);
    expect(useUiStore.getState().undoStack).toHaveLength(3);

    expect(await useUiStore.getState().undo()).toBe(true);
    expect((await itemRepo.get(created.id))!.title).toBe('First');

    expect(await useUiStore.getState().undo()).toBe(true);
    const restored = (await itemRepo.get(created.id))!;
    expect(restored.title).toBe('Draft');
    expect(restored.notes).toBe('base');
    expect(restored.history).toEqual([]);

    expect(await useUiStore.getState().undo()).toBe(true);
    expect(await itemRepo.get(created.id)).toBeUndefined();
  });
});

describe('history cap', () => {
  function historyEntries(count: number): Item['history'] {
    return Array.from({ length: count }, (_, i) => ({
      id: `h${i}`,
      timestamp: i,
      field: 'Title',
      oldValue: `v${i - 1}`,
      newValue: `v${i}`,
      user: 'User',
    }));
  }

  /** The stored row as written, bypassing `itemRepo`'s normalize-on-read. */
  async function rawItem(id: string): Promise<Item> {
    return (await db.items.get(id))!;
  }

  it('caps history at MAX_HISTORY via patchItem keeping newest, and undo still works', async () => {
    const item = createItem({ kind: 'task', title: 'base' });
    await itemRepo.create(item);

    const edits = MAX_HISTORY + 10;
    for (let i = 1; i <= edits; i++) {
      await patchItem(item.id, { title: `Title ${i}` }, { silent: true });
    }

    const stored = await rawItem(item.id);
    expect(stored.history).toHaveLength(MAX_HISTORY);
    expect(stored.history[0]).toMatchObject({
      field: 'Title',
      oldValue: `Title ${edits - MAX_HISTORY}`,
      newValue: `Title ${edits - MAX_HISTORY + 1}`,
    });
    expect(stored.history.at(-1)).toMatchObject({
      field: 'Title',
      oldValue: `Title ${edits - 1}`,
      newValue: `Title ${edits}`,
    });

    expect(await useUiStore.getState().undo()).toBe(true);
    const undone = await rawItem(item.id);
    expect(undone.title).toBe(`Title ${edits - 1}`);
    expect(undone.history).toHaveLength(MAX_HISTORY);
  });

  it('caps history on the saveItem and patchItemAtomic paths from an oversized row', async () => {
    const item: Item = {
      ...createItem({ kind: 'task', title: 'Seeded' }),
      history: historyEntries(MAX_HISTORY + 20),
    };
    await itemRepo.create(item);

    await saveItem({ ...item, title: 'Saved' }, { silent: true });

    let stored = await rawItem(item.id);
    expect(stored.title).toBe('Saved');
    expect(stored.history).toHaveLength(MAX_HISTORY);
    expect(stored.history.at(-1)).toMatchObject({
      field: 'Title',
      oldValue: 'Seeded',
      newValue: 'Saved',
    });

    await toggleDone(stored);

    stored = await rawItem(item.id);
    expect(stored.status).toBe('done');
    expect(stored.history).toHaveLength(MAX_HISTORY);
    expect(stored.history.at(-2)).toMatchObject({
      field: 'Status',
      oldValue: 'todo',
      newValue: 'done',
    });
    expect(stored.history.at(-1)?.field).toBe('Completed At');
  });
});

describe('deleteItem', () => {
  it('restores the parent and every descendant on undo', async () => {
    await itemRepo.createMany([
      task('p', 'Parent'),
      task('c', 'Child', 'p'),
      task('g', 'Grandchild', 'c'),
    ]);
    const before = await itemRepo.all();
    const parent = (await itemRepo.get('p'))!;

    await deleteItem(parent);
    expect(await itemRepo.all()).toHaveLength(0);

    await useUiStore.getState().undo();

    const after = await itemRepo.all();
    expect(after).toHaveLength(before.length);
    expect(relationships(after)).toEqual(relationships(before));
  });

  it('does not restore unrelated items that were never deleted', async () => {
    await itemRepo.createMany([
      task('p', 'Parent'),
      task('c', 'Child', 'p'),
      task('other', 'Unrelated'),
    ]);
    await deleteItem((await itemRepo.get('p'))!);

    await useUiStore.getState().undo();

    const ids = (await itemRepo.all()).map((i) => i.id).sort();
    expect(ids).toEqual(['c', 'other', 'p']);
  });
});

describe('deleteItems', () => {
  it('deletes the selection and every transitive descendant', async () => {
    await itemRepo.createMany([
      task('p', 'Parent'),
      task('c', 'Child', 'p'),
      task('g', 'Grandchild', 'c'),
    ]);

    await deleteItems([(await itemRepo.get('p'))!]);

    expect(await itemRepo.all()).toHaveLength(0);
  });

  it('restores the selection and descendants on undo, leaving siblings untouched', async () => {
    await itemRepo.createMany([
      task('p', 'Parent'),
      task('c', 'Child', 'p'),
      task('g', 'Grandchild', 'c'),
      task('other', 'Unrelated'),
    ]);
    const before = await itemRepo.all();

    await deleteItems([(await itemRepo.get('p'))!]);
    expect((await itemRepo.all()).map((i) => i.id).sort()).toEqual(['other']);

    await useUiStore.getState().undo();

    const after = await itemRepo.all();
    expect(after).toHaveLength(before.length);
    expect(relationships(after)).toEqual(relationships(before));
  });

  it('does nothing for an empty selection', async () => {
    await itemRepo.createMany([task('p', 'Parent'), task('c', 'Child', 'p')]);
    const before = await itemRepo.all();
    const toastsBefore = useUiStore.getState().toasts;
    useUiStore.getState().pushUndo({ label: 'Prior', run: () => {} });

    await deleteItems([]);

    const stack = useUiStore.getState().undoStack;
    expect(stack).toHaveLength(1);
    expect(stack[0].label).toBe('Prior');
    expect(useUiStore.getState().toasts).toEqual(toastsBefore);
    expect(await itemRepo.all()).toEqual(before);
  });

  it('handles a selection containing both a parent and its child', async () => {
    await itemRepo.createMany([
      task('p', 'Parent'),
      task('c', 'Child', 'p'),
      task('g', 'Grandchild', 'c'),
    ]);
    const before = await itemRepo.all();

    await deleteItems([(await itemRepo.get('p'))!, (await itemRepo.get('c'))!]);
    expect(await itemRepo.all()).toHaveLength(0);

    await useUiStore.getState().undo();

    const after = await itemRepo.all();
    expect(after).toHaveLength(before.length);
    expect(relationships(after)).toEqual(relationships(before));
  });

  it('reports the selection plus descendants in its label and toast', async () => {
    await itemRepo.createMany([
      task('p', 'Parent'),
      task('c', 'Child', 'p'),
      task('g', 'Grandchild', 'c'),
    ]);

    await deleteItems([(await itemRepo.get('p'))!]);

    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Delete 3 items']);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['Deleted 3 items']);
  });
});

describe('archiveItem (#191)', () => {
  it('shows a naming Undo toast at the undo-toast duration; Undo restores archivedAt null', async () => {
    await itemRepo.create(task('a1', 'Archive me'));
    await archiveItem((await itemRepo.get('a1'))!);
    expect((await itemRepo.get('a1'))!.archivedAt).not.toBeNull();
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    const toast = useUiStore.getState().toasts.at(-1)!;
    expect([toast.message, toast.actionLabel, toast.duration]).toEqual([
      'Archived “Archive me”',
      'Undo',
      UNDO_TOAST_DURATION_MS,
    ]);

    // The toast is pinned to its own undo entry, not whatever is newest.
    useUiStore.getState().pushUndo({ label: 'Later', run: () => {} });
    await toast.onAction?.();
    expect((await itemRepo.get('a1'))!.archivedAt).toBeNull();
    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Later']);
  });
});

describe('bulk patch actions (grouped undo)', () => {
  it('completes 3 items with one undo entry and one toast; one Undo restores all', async () => {
    await itemRepo.createMany([task('b1', 'One'), task('b2', 'Two'), task('b3', 'Three')]);
    await completeItems(await itemRepo.all());
    expect((await itemRepo.all()).map((i) => i.status).sort()).toEqual(['done', 'done', 'done']);
    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Complete 3 items']);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['Completed 3 items']);
    expect(useUiStore.getState().toasts[0].actionLabel).toBe('Undo');

    expect(await useUiStore.getState().undo()).toBe(true);
    expect((await itemRepo.all()).map((i) => i.status).sort()).toEqual(['todo', 'todo', 'todo']);
  });

  it('archives 30 items under one grouped entry that one Undo fully restores', async () => {
    await itemRepo.createMany(Array.from({ length: 30 }, (_, i) => task(`bulk-${i}`, `Item ${i}`)));
    await archiveItems(await itemRepo.all());
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    expect((await itemRepo.all()).every((i) => i.archivedAt !== null)).toBe(true);

    expect(await useUiStore.getState().undo()).toBe(true);
    const restored = await itemRepo.all();
    expect(restored).toHaveLength(30);
    expect(restored.every((i) => i.archivedAt === null)).toBe(true);
  });

  it('moves items with one undo entry and restores archived items likewise', async () => {
    await itemRepo.createMany([task('m1', 'One'), task('m2', 'Two')]);
    const archived = task('m3', 'Three');
    await itemRepo.create({ ...archived, archivedAt: Date.now() });

    await moveItems(
      (await itemRepo.all()).filter((i) => i.id !== 'm3'),
      'list-x',
    );
    expect((await itemRepo.all()).filter((i) => i.listId === 'list-x')).toHaveLength(2);
    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Move 2 items']);
    await useUiStore.getState().undo();
    expect((await itemRepo.all()).every((i) => i.listId === null)).toBe(true);

    await restoreItems([(await itemRepo.get('m3'))!]);
    expect((await itemRepo.get('m3'))!.archivedAt).toBeNull();
    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Restore 1 items']);
    await useUiStore.getState().undo();
    expect((await itemRepo.get('m3'))!.archivedAt).not.toBeNull();
  });

  it('does nothing (no undo, no toast) for an empty or already-matching selection', async () => {
    await itemRepo.createMany([task('n1', 'One')]);
    await completeItems([]);
    await moveItems(await itemRepo.all(), null);
    expect(useUiStore.getState().undoStack).toEqual([]);
    expect(useUiStore.getState().toasts).toEqual([]);
    expect((await itemRepo.get('n1'))!.status).toBe('todo');
  });
});

describe('toast Undo scoping', () => {
  async function deleteAlphaThenEditBeta() {
    await itemRepo.createMany([task('a', 'Alpha'), task('b', 'Beta')]);
    await deleteItem((await itemRepo.get('a'))!);
    await saveItem({ ...(await itemRepo.get('b'))!, title: 'Beta edited' });
    const deleteToast = useUiStore.getState().toasts.find((t) => t.actionLabel === 'Undo')!;
    return deleteToast;
  }

  it('invokes the undo entry its own action pushed, not the newest one', async () => {
    const deleteToast = await deleteAlphaThenEditBeta();

    await deleteToast.onAction?.();

    expect((await itemRepo.get('a'))?.title).toBe('Alpha');
    expect((await itemRepo.get('b'))?.title).toBe('Beta edited');
    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Edit “Beta edited”']);
  });

  it('still pops the newest entry when undo is called without an id', async () => {
    await deleteAlphaThenEditBeta();

    expect(await useUiStore.getState().undo()).toBe(true);

    expect((await itemRepo.get('b'))?.title).toBe('Beta');
    expect(await itemRepo.get('a')).toBeUndefined();
  });

  it('is a safe no-op when the entry was evicted by the stack cap', async () => {
    const deleteToast = await deleteAlphaThenEditBeta();
    for (let i = 0; i < 25; i++) {
      useUiStore.getState().pushUndo({ label: `Filler ${i}`, run: () => {} });
    }
    const top = useUiStore.getState().undoStack[24];

    await deleteToast.onAction?.();

    expect(await itemRepo.get('a')).toBeUndefined();
    expect(useUiStore.getState().undoStack).toHaveLength(25);
    expect(useUiStore.getState().undoStack[24]).toBe(top);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toContain('Undo expired');
  });
});

describe('skipOccurrence', () => {
  const OCC = '2026-07-20';
  const OTHER = '2026-07-27';

  it('adds the key to the exceptions and keeps the rest of the series', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await skipOccurrence(before, OCC);

    const after = (await itemRepo.get('s'))!;
    expect(after.recurrence?.exceptions).toEqual([OCC]);
    expect(seriesOf(after)).toEqual(seriesOf(before));
    // Only the skipped day disappears from expansion.
    expect(occurrenceAt(after, OCC)).toBeUndefined();
    expect(displayed(occurrenceAt(after, OTHER))).toEqual(displayed(occurrenceAt(before, OTHER)));
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['Occurrence skipped']);
  });

  it('does not write a draft rule the editor never saved', async () => {
    await itemRepo.create(weeklyTask('s'));
    const stored = (await itemRepo.get('s'))!;
    const draft = {
      ...stored,
      recurrence: { ...stored.recurrence!, freq: 'monthly' as const },
    };

    await skipOccurrence(draft, OCC);

    const after = (await itemRepo.get('s'))!;
    expect(after.recurrence?.freq).toBe('weekly');
    expect(after.recurrence?.exceptions).toEqual([OCC]);
  });

  it('restores the series on undo', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await skipOccurrence(before, OCC);
    expect(useUiStore.getState().undoStack).toHaveLength(1);

    await useUiStore.getState().undo();

    expect(await itemRepo.get('s')).toEqual(before);
  });

  it('writes nothing for a key that is already skipped, or without a recurrence', async () => {
    await itemRepo.create(weeklyTask('s'));
    const stored = (await itemRepo.get('s'))!;
    await skipOccurrence(stored, OCC);
    const afterFirst = (await itemRepo.get('s'))!;

    await skipOccurrence(afterFirst, OCC);
    await skipOccurrence(task('p', 'Parent'), OCC);

    expect(await itemRepo.get('s')).toEqual(afterFirst);
    expect(await itemRepo.get('p')).toBeUndefined();
    expect(useUiStore.getState().undoStack).toHaveLength(1);
  });

  it('keeps both skipped keys when two skips run concurrently', async () => {
    await itemRepo.create(weeklyTask('s'));
    const stale = (await itemRepo.get('s'))!;

    await Promise.all([skipOccurrence(stale, OCC), skipOccurrence(stale, OTHER)]);

    const after = (await itemRepo.get('s'))!;
    expect([...after.recurrence!.exceptions].sort()).toEqual([OCC, OTHER].sort());
    expect(useUiStore.getState().undoStack).toHaveLength(2);

    expect(await useUiStore.getState().undo()).toBe(true);
    expect((await itemRepo.get('s'))!.recurrence!.exceptions).toHaveLength(1);
    expect(await useUiStore.getState().undo()).toBe(true);
    expect((await itemRepo.get('s'))!.recurrence!.exceptions).toEqual([]);
  });
});

describe('numeric goal quick-log (#172)', () => {
  async function numericGoal(current: number) {
    const item = createItem({ kind: 'goal', title: 'Save money' });
    if (item.kind !== 'goal') throw new Error('expected a goal');
    item.data = { metric: { type: 'numeric', current, target: 1000, unit: '$' }, horizon: 'month' };
    await itemRepo.create(item);
    return item;
  }

  it('adjusts/sets/clamps atomically without history, ignores non-numeric goals', async () => {
    const goal = await numericGoal(3);
    await Promise.all([
      adjustNumericGoalCurrent(goal.id, 1),
      adjustNumericGoalCurrent(goal.id, 1),
      adjustNumericGoalCurrent(goal.id, -1),
    ]);
    let stored = (await itemRepo.get(goal.id))!;
    if (stored.kind !== 'goal') throw new Error('expected a goal');
    expect(stored.data.metric).toEqual({ type: 'numeric', current: 4, target: 1000, unit: '$' });
    expect(stored.history).toEqual([]);
    expect(useUiStore.getState().toasts).toEqual([]);
    await setNumericGoalCurrent(goal.id, -5);
    stored = (await itemRepo.get(goal.id))!;
    if (stored.kind !== 'goal') throw new Error('expected a goal');
    expect(stored.data.metric).toEqual({ type: 'numeric', current: 0, target: 1000, unit: '$' });
    expect(stored.history).toEqual([]);
    await adjustNumericGoalCurrent(goal.id, -1);
    expect(await itemRepo.get(goal.id)).toEqual(stored);
    const binary = createItem({ kind: 'goal', title: 'Binary' });
    if (binary.kind !== 'goal') throw new Error('expected a goal');
    binary.data = { metric: { type: 'binary', current: 0 }, horizon: 'week' };
    await itemRepo.create(binary);
    const binaryBefore = await itemRepo.get(binary.id);
    await adjustNumericGoalCurrent(binary.id, 1);
    await setNumericGoalCurrent(binary.id, 5);
    expect(await itemRepo.get(binary.id)).toEqual(binaryBefore);
  });
});

describe('toggleDone (plain item)', () => {
  it('marks a task done and back, recording status history, with each undo restoring the prior row', async () => {
    const item = createItem({ kind: 'task', title: 'Plain task' });
    await itemRepo.create(item);
    const before = (await itemRepo.get(item.id))!;

    await toggleDone(before);

    const done = (await itemRepo.get(item.id))!;
    expect(done.status).toBe('done');
    expect(done.completedAt).toBeGreaterThan(0);
    expect(done.history.map((entry) => entry.field)).toEqual(['Status', 'Completed At']);
    expect(useUiStore.getState().undoStack).toHaveLength(1);

    await toggleDone(done);

    const todo = (await itemRepo.get(item.id))!;
    expect(todo.status).toBe('todo');
    expect(todo.completedAt).toBeNull();
    expect(todo.history).toHaveLength(4);
    expect(useUiStore.getState().undoStack).toHaveLength(2);

    expect(await useUiStore.getState().undo()).toBe(true);
    expect((await itemRepo.get(item.id))!.status).toBe('done');

    expect(await useUiStore.getState().undo()).toBe(true);
    expect(await itemRepo.get(item.id)).toEqual(before);
  });

  it('shows an Undo toast on complete and uncomplete without double-pushing undo', async () => {
    const item = createItem({ kind: 'task', title: 'Toast task' });
    await itemRepo.create(item);
    await toggleDone((await itemRepo.get(item.id))!);
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    expect(useUiStore.getState().toasts.map((t) => [t.message, t.actionLabel])).toEqual([
      ['Completed “Toast task”', 'Undo'],
    ]);
    expect(useUiStore.getState().toasts[0].duration).toBe(10_000);

    await toggleDone((await itemRepo.get(item.id))!);
    expect(useUiStore.getState().undoStack).toHaveLength(2);
    const toast = useUiStore.getState().toasts.at(-1)!;
    expect([toast.message, toast.actionLabel]).toEqual(['Reopened “Toast task”', 'Undo']);

    await toast.onAction?.();
    expect((await itemRepo.get(item.id))!.status).toBe('done');
  });
});

describe('toggleDone (occurrence)', () => {
  const OCC = '2026-07-20';
  const OTHER = '2026-07-27';

  it('toggles only the targeted occurrence and restores it on undo', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await toggleDone(before, OCC);

    const after = (await itemRepo.get('s'))!;
    expect(after.occurrences[OCC]).toMatchObject({ status: 'done' });
    expect(after.occurrences[OCC].completedAt).toBeGreaterThan(0);
    expect(after.occurrences[OTHER]).toBeUndefined();
    expect(after.status).toBe('todo');
    expect(displayed(occurrenceAt(after, OCC))).toMatchObject({ status: 'done' });
    expect(displayed(occurrenceAt(after, OTHER))).toEqual(displayed(occurrenceAt(before, OTHER)));

    expect(await useUiStore.getState().undo()).toBe(true);
    expect(await itemRepo.get('s')).toEqual(before);
  });

  it('shows an Undo toast when an occurrence is completed', async () => {
    await itemRepo.create(weeklyTask('s2'));
    await toggleDone((await itemRepo.get('s2'))!, OCC);
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    expect(useUiStore.getState().toasts.map((t) => [t.message, t.actionLabel])).toEqual([
      ['Completed “Standup”', 'Undo'],
    ]);
  });
});

describe('bill paid state (card toggle ↔ BillsView)', () => {
  const OCC = '2026-07-20';

  async function storedBill(id: string): Promise<BillItem> {
    return (await itemRepo.get(id)) as BillItem;
  }

  it('checking a bill occurrence records the full payment and done state under one undo', async () => {
    await itemRepo.create(weeklyBill('b1'));
    const before = await storedBill('b1');

    await toggleDone(before, OCC);

    const after = await storedBill('b1');
    expect(after.data.payments[OCC]).toMatchObject({ amount: 100 });
    expect(after.data.payments[OCC].paidAt).toBeGreaterThan(0);
    expect(after.occurrences[OCC]).toMatchObject({ status: 'done' });
    expect(resolveOccurrenceStatus(after, OCC).status).toBe('done');
    // Payment writes stay history-silent; the whole toggle is one undo entry.
    expect(after.history).toEqual(before.history);
    expect(useUiStore.getState().undoStack).toHaveLength(1);

    expect(await useUiStore.getState().undo()).toBe(true);
    expect(await storedBill('b1')).toEqual(before);
  });

  it('unchecking a bill occurrence removes both the payment and the done state', async () => {
    await itemRepo.create(weeklyBill('b2'));
    await toggleDone(await storedBill('b2'), OCC);
    expect((await storedBill('b2')).data.payments[OCC]).toMatchObject({ amount: 100 });
    await toggleDone(await storedBill('b2'), OCC);

    const after = await storedBill('b2');
    expect(after.data.payments[OCC]).toBeUndefined();
    expect(after.occurrences[OCC]).toMatchObject({ status: 'todo', completedAt: null });
    expect(resolveOccurrenceStatus(after, OCC).status).toBe('todo');
  });

  it('a BillsView payment checks the calendar card; unchecking there clears the payment', async () => {
    await itemRepo.create(weeklyBill('b3'));
    const before = await storedBill('b3');

    expect(await recordBillPayment(before, OCC, 40)).toBe(true);
    const paid = await storedBill('b3');
    expect(paid.data.payments[OCC]).toMatchObject({ amount: 40 });
    expect(paid.occurrences[OCC]).toMatchObject({ status: 'done' });
    expect(resolveOccurrenceStatus(paid, OCC).status).toBe('done');
    expect(paid.history).toEqual(before.history);

    await toggleDone(paid, OCC);
    const cleared = await storedBill('b3');
    expect(cleared.data.payments[OCC]).toBeUndefined();
    expect(resolveOccurrenceStatus(cleared, OCC).status).toBe('todo');
  });

  it('a plain (series-level) bill toggle pays its sole occurrence; a legacy payment reads done', async () => {
    const bill = weeklyBill('b4');
    bill.recurrence = null;
    bill.start = OCC;
    bill.occurrences = {};
    bill.data.payments = { [OCC]: { paidAt: 7, amount: 100 } };
    await itemRepo.create(bill);
    // Paid before the sync existed: series status todo, but the payment reads as done.
    expect(resolveOccurrenceStatus(bill, OCC).status).toBe('done');

    await toggleDone(await storedBill('b4'));
    const after = await storedBill('b4');
    expect(after.status).toBe('done');
    expect(after.data.payments[OCC]).toMatchObject({ amount: 100 });
    expect(after.occurrences[OCC]).toMatchObject({ status: 'done' });
    expect(useUiStore.getState().undoStack).toHaveLength(1);
  });
});

describe('toggleDone (habit)', () => {
  const today = todayOccKey();

  it('records a streak history entry and restores status and streak on undo', async () => {
    await itemRepo.create(habit('h', today));
    const before = await storedHabit('h');
    expect(before.data.streak).toEqual({ current: 0, best: 0, lastAt: null });

    await toggleDone(before, today);

    const toggled = await storedHabit('h');
    expect(toggled.occurrences[today]).toMatchObject({ status: 'done' });
    expect(toggled.data.streak).toEqual({ current: 1, best: 1, lastAt: today });
    const streakEntry = toggled.history.find((entry) => entry.field === 'Data');
    expect(streakEntry?.oldValue).toContain('"current":0');
    expect(streakEntry?.newValue).toContain('"current":1');

    await useUiStore.getState().undo();

    const undone = await storedHabit('h');
    expect(undone.occurrences[today]?.status ?? 'todo').toBe('todo');
    expect(undone.data.streak).toEqual(before.data.streak);
    expect(undone).toEqual(before);
  });

  it('pushes a single undo entry so one undo reverts the whole toggle', async () => {
    await itemRepo.create(habit('h', today));
    const before = await storedHabit('h');

    await toggleDone(before, today);
    expect(useUiStore.getState().undoStack).toHaveLength(1);

    expect(await useUiStore.getState().undo()).toBe(true);
    expect(await itemRepo.get('h')).toEqual(before);
  });

  it('computes the streak from the persisted occurrences, not the stale prop', async () => {
    await itemRepo.create(habit('h', dayOffset(-4)));
    const stored = await storedHabit('h');
    stored.occurrences[dayOffset(-2)] = { status: 'done', completedAt: 1 };
    stored.occurrences[dayOffset(-1)] = { status: 'done', completedAt: 1 };
    await itemRepo.create(stored);
    // A caller holding an older snapshot: its occurrence map is empty.
    const stale = { ...stored, occurrences: {} };

    await toggleDone(stale);

    expect((await storedHabit('h')).data.streak).toEqual({
      current: 2,
      best: 2,
      lastAt: dayOffset(-1),
    });
  });

  it('derives the streak atomically so concurrent toggles match the final state', async () => {
    const yesterday = dayOffset(-1);
    const today = todayOccKey();
    await itemRepo.create(habit('h', yesterday));
    const before = await storedHabit('h');

    await Promise.all([toggleDone(before, yesterday), toggleDone(before, today)]);

    const after = await storedHabit('h');
    expect(after.occurrences[yesterday]?.status).toBe('done');
    expect(after.occurrences[today]?.status).toBe('done');
    // The persisted streak must describe the final occurrence state, not a stale snapshot.
    expect(after.data.streak).toEqual(habitStreak(after));
    expect(after.data.streak.current).toBe(2);
    expect(useUiStore.getState().undoStack).toHaveLength(2);
  });

  it('writes the occurrence and the derived streak in a single row write', async () => {
    await itemRepo.create(habit('h', today));
    const before = await storedHabit('h');

    let writes = 0;
    const count = () => {
      writes++;
    };
    const updating = db.items.hook('updating');
    const creating = db.items.hook('creating');
    updating.subscribe(count);
    creating.subscribe(count);
    try {
      await toggleDone(before, today);
    } finally {
      updating.unsubscribe(count);
      creating.unsubscribe(count);
    }

    expect(writes).toBe(1);
    expect((await storedHabit('h')).data.streak.current).toBe(1);
  });
});

describe('toggleHabitOccurrence', () => {
  /** Weekly on Mondays, anchored Mon 2026-07-20; 2026-07-21 is the Tuesday after. */
  function weeklyMondayHabit(id: string): HabitItem {
    const item = habit(id, '2026-07-20');
    item.recurrence = { ...item.recurrence!, freq: 'weekly', byWeekday: [1] };
    return item;
  }

  it('writes nothing when the habit has no occurrence today (off-schedule Tuesday)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-21T12:00:00'));
      await itemRepo.create(weeklyMondayHabit('off'));
      const before = await storedHabit('off');

      await toggleHabitOccurrence(before);

      const after = await storedHabit('off');
      expect(after.occurrences).toEqual({});
      expect(after).toEqual(before);
      expect(useUiStore.getState().undoStack).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('toggles normally on a scheduled day (Monday) and updates the streak', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-20T12:00:00'));
      await itemRepo.create(weeklyMondayHabit('on'));
      const before = await storedHabit('on');

      await toggleHabitOccurrence(before);

      const after = await storedHabit('on');
      expect(after.occurrences['2026-07-20']).toMatchObject({ status: 'done' });
      expect(after.data.streak.current).toBe(1);
      expect(habitStreak(after).current).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('toggleHabitOccurrenceOn (backfill)', () => {
  it('backfills a missed scheduled day within 7 days, updates streak, re-toggle undoes only that day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-22T12:00:00'));
      await itemRepo.create({
        ...habit('bf', '2026-07-20'),
        occurrences: { '2026-07-20': { status: 'done', completedAt: 1 } },
      });
      await toggleHabitOccurrenceOn(await storedHabit('bf'), '2026-07-21');
      let after = await storedHabit('bf');
      expect(after.occurrences['2026-07-21']).toMatchObject({ status: 'done' });
      expect(habitStreak(after).current).toBe(2);

      await toggleHabitOccurrenceOn(after, '2026-07-21');
      after = await storedHabit('bf');
      expect(after.occurrences['2026-07-21']?.status).not.toBe('done');
      expect(after.occurrences['2026-07-20']?.status).toBe('done');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is inert for future, non-scheduled, and older-than-7-days keys', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-21T12:00:00'));
      const item = habit('inert', '2026-07-13');
      item.recurrence = { ...item.recurrence!, freq: 'weekly', byWeekday: [1] };
      await itemRepo.create(item);
      const before = await storedHabit('inert');
      for (const key of ['2026-07-27', '2026-07-21', '2026-07-18', '2026-07-13']) {
        await toggleHabitOccurrenceOn(before, key);
      }
      const after = await storedHabit('inert');
      expect(after.occurrences).toEqual({});
      expect(useUiStore.getState().undoStack).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a backfilled day toward its own week period (weekly target)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-22T12:00:00'));
      const item = habit('wk', '2026-07-06');
      item.data.target = { count: 1, per: 'week' };
      item.occurrences = {
        '2026-07-06': { status: 'done', completedAt: 1 },
        '2026-07-20': { status: 'done', completedAt: 1 },
      };
      await itemRepo.create(item);
      // Sun 2026-07-19 fills the Jul 13 week, bridging Jul 6 and Jul 20 weeks.
      await toggleHabitOccurrenceOn(await storedHabit('wk'), '2026-07-19');
      const after = await storedHabit('wk');
      expect(after.occurrences['2026-07-19']).toMatchObject({ status: 'done' });
      expect(habitStreak(after).current).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('#70 count habit today tap (Option A)', () => {
  const setup = async (id: string, target?: { count: number; per: 'day' | 'week' }) => {
    const item = habit(id, '2026-07-20');
    if (target) item.data.target = target;
    await itemRepo.create(item);
    return storedHabit(id);
  };
  const tap = async (id: string, key?: string, times = 1) => {
    for (let i = 0; i < times; i++)
      await (key
        ? toggleHabitOccurrenceOn(await storedHabit(id), key)
        : toggleHabitOccurrence(await storedHabit(id)));
    return storedHabit(id);
  };
  const at = (now: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
  };

  it('tap×2 of 3 → not done + fractional rate; 3rd → done+streak; tap when met resets; undo per tap', async () => {
    try {
      at('2026-07-22T12:00:00');
      await setup('cnt', { count: 3, per: 'day' });
      let after = await tap('cnt', undefined, 2);
      expect(after.occurrences['2026-07-22']).toMatchObject({ count: 2 });
      expect(resolveOccurrenceStatus(after, '2026-07-22').status).not.toBe('done');
      const { itemCompletionStats } = await import('./stats');
      expect(itemCompletionStats(after, new Date(2026, 6, 22), new Date(2026, 6, 22)).rate).toBe(
        67,
      );
      expect(useUiStore.getState().undoStack).toHaveLength(2);
      after = await tap('cnt');
      expect(after.occurrences['2026-07-22']).toMatchObject({ count: 3, status: 'done' });
      expect(habitStreak(after).current).toBe(1);
      after = await tap('cnt');
      expect(after.occurrences['2026-07-22']).toMatchObject({ count: 0 });
      expect(resolveOccurrenceStatus(after, '2026-07-22').status).not.toBe('done');
      expect(habitStreak(after).current).toBe(0);
      await useUiStore.getState().undo();
      expect((await storedHabit('cnt')).occurrences['2026-07-22']).toMatchObject({
        count: 3,
        status: 'done',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('boolean 1x habit regression: toggles done/todo with no count field', async () => {
    try {
      at('2026-07-22T12:00:00');
      await setup('bool1');
      let after = await tap('bool1');
      expect(after.occurrences['2026-07-22']?.status).toBe('done');
      expect(after.occurrences['2026-07-22']?.count).toBeUndefined();
      after = await tap('bool1');
      expect(after.occurrences['2026-07-22']?.status).not.toBe('done');
    } finally {
      vi.useRealTimers();
    }
  });

  it('backfill increments: 2/3 not done, 3rd done; weekly 5 needs 5', async () => {
    try {
      at('2026-07-22T12:00:00');
      await setup('bf3', { count: 3, per: 'day' });
      let after = await tap('bf3', '2026-07-21', 2);
      expect(after.occurrences['2026-07-21']).toMatchObject({ count: 2 });
      expect(resolveOccurrenceStatus(after, '2026-07-21').status).not.toBe('done');
      expect(habitStreak(after).current).toBe(0);
      after = await tap('bf3', '2026-07-21');
      expect(after.occurrences['2026-07-21']).toMatchObject({ count: 3, status: 'done' });
      expect(habitStreak(after).current).toBe(1);
      await setup('bf5', { count: 5, per: 'week' });
      expect(habitStreak(await tap('bf5', '2026-07-21', 4)).current).toBe(0);
      expect(habitStreak(await tap('bf5', '2026-07-21')).current).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('restHabitOccurrences (#165)', () => {
  it('rests a range atomically, freezes the streak, undo restores the break', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-22T12:00:00'));
      await itemRepo.create({
        ...habit('rest', '2026-07-20'),
        occurrences: { '2026-07-20': { status: 'done', completedAt: 1 } },
      });
      const before = await storedHabit('rest');
      expect(habitStreak(before).current).toBe(0);
      await restHabitOccurrences(before, ['2026-07-21', '2026-07-22']);
      const after = await storedHabit('rest');
      expect(after.recurrence?.exceptions).toEqual(['2026-07-21', '2026-07-22']);
      expect(habitStreak(after)).toMatchObject({ current: 1, best: 1 });
      expect(useUiStore.getState().undoStack).toHaveLength(1);
      await useUiStore.getState().undo();
      expect(await itemRepo.get('rest')).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rested days are not backfillable; missed and done days are unaffected', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-22T12:00:00'));
      const item = habit('bf-rest', '2026-07-20');
      item.recurrence!.exceptions = ['2026-07-21'];
      item.occurrences = { '2026-07-20': { status: 'done', completedAt: 1 } };
      await itemRepo.create(item);
      await toggleHabitOccurrenceOn(await storedHabit('bf-rest'), '2026-07-21');
      let after = await storedHabit('bf-rest');
      expect(after.occurrences['2026-07-21']).toBeUndefined();
      await toggleHabitOccurrenceOn(after, '2026-07-22');
      after = await storedHabit('bf-rest');
      expect(after.occurrences['2026-07-22']?.status).toBe('done');
      expect(after.occurrences['2026-07-20']?.status).toBe('done');
      const undos = useUiStore.getState().undoStack.length;
      await restHabitOccurrences(after, ['2026-07-21']);
      expect(useUiStore.getState().undoStack.length).toBe(undos);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('setStatus (occurrences)', () => {
  const K1 = '2026-07-20';
  const K2 = '2026-07-21';

  it('merges into the persisted map so a stale snapshot cannot drop a sibling write', async () => {
    await itemRepo.create(habit('h', K1));
    const stale = await storedHabit('h');

    await setStatus(stale, 'done', K1);
    await setStatus(stale, 'done', K2);

    const after = await storedHabit('h');
    expect(after.occurrences[K1]?.status).toBe('done');
    expect(after.occurrences[K2]?.status).toBe('done');
    expect(useUiStore.getState().undoStack).toHaveLength(2);

    expect(await useUiStore.getState().undo()).toBe(true);
    const firstUndo = await storedHabit('h');
    expect(firstUndo.occurrences[K1]?.status).toBe('done');
    expect(firstUndo.occurrences[K2]).toBeUndefined();

    expect(await useUiStore.getState().undo()).toBe(true);
    const restored = await storedHabit('h');
    expect(restored.occurrences[K1]).toBeUndefined();
    expect(restored.occurrences[K2]).toBeUndefined();
  });

  it('persists both keys when two status writes run concurrently', async () => {
    await itemRepo.create(habit('h', K1));
    const stale = await storedHabit('h');

    await Promise.all([setStatus(stale, 'done', K1), setStatus(stale, 'done', K2)]);

    const after = await storedHabit('h');
    expect(after.occurrences[K1]?.status).toBe('done');
    expect(after.occurrences[K2]?.status).toBe('done');
    expect(useUiStore.getState().undoStack).toHaveLength(2);

    expect(await useUiStore.getState().undo()).toBe(true);
    const firstUndo = await storedHabit('h');
    expect([firstUndo.occurrences[K1], firstUndo.occurrences[K2]].filter(Boolean)).toHaveLength(1);

    expect(await useUiStore.getState().undo()).toBe(true);
    expect((await storedHabit('h')).occurrences).toEqual({});
  });

  it('writes nothing and pushes no undo entry when the persisted status already matches', async () => {
    await itemRepo.create(habit('h', K1));
    await setStatus(await storedHabit('h'), 'done', K1);
    const persisted = await storedHabit('h');
    const undoDepth = useUiStore.getState().undoStack.length;

    await setStatus({ ...persisted, occurrences: {} }, 'done', K1);

    expect(useUiStore.getState().undoStack).toHaveLength(undoDepth);
    expect(await storedHabit('h')).toEqual(persisted);
  });
});

describe('updateRecurring (scope: occurrence)', () => {
  const OCC = '2026-07-20';
  const OTHER = '2026-07-27';

  /** The whole draft as the editor hands it over, series-only fields included. */
  const fullPatch = {
    title: 'Standup (retro)',
    notes: 'retro notes',
    status: 'done' as const,
    urgency: 'high' as const,
    importance: 'high' as const,
    tags: ['retro'],
    allDay: true,
    start: '2026-07-20T11:00',
    end: '2026-07-20T12:00',
    reminders: [{ id: 'r2', offsetMinutes: -5 }],
    data: { estimateMinutes: 45 },
  };

  it('writes only the override, leaving every series field untouched', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, fullPatch);

    const after = (await itemRepo.get('s'))!;
    expect(after.recurrence?.overrides).toEqual({
      [OCC]: {
        start: '2026-07-20T11:00',
        end: '2026-07-20T12:00',
        allDay: true,
        title: 'Standup (retro)',
        notes: 'retro notes',
      },
    });
    expect(seriesOf(after)).toEqual(seriesOf(before));
    // Status is the one field an occurrence owns outside the override, and it lands in the
    // same map the card checkbox writes.
    expect(Object.keys(after.occurrences)).toEqual([OCC]);
    expect(after.occurrences[OCC]).toMatchObject({ status: 'done' });
    expect(after.occurrences[OCC].completedAt).toBeGreaterThan(0);
    expect(after.history).toHaveLength(1);
    expect(after.history[0]).toMatchObject({ field: 'Recurrence' });
    expect(after.history[0].newValue).toContain('"2026-07-20"');
  });

  it('keeps the occurrence status, its checkbox and the resolved status in agreement', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, { status: 'doing' });
    const markedDoing = (await itemRepo.get('s'))!;
    expect(markedDoing.occurrences[OCC]).toMatchObject({ status: 'doing', completedAt: null });
    expect(occurrenceAt(markedDoing, OCC).status).toBe('doing');
    // No second copy of the status anywhere.
    expect('status' in (markedDoing.recurrence!.overrides[OCC] ?? {})).toBe(false);

    await toggleDone(markedDoing, OCC);
    const ticked = (await itemRepo.get('s'))!;
    expect(ticked.occurrences[OCC].status).toBe('done');
    expect(occurrenceAt(ticked, OCC).status).toBe('done');
    expect(ticked.occurrences[OCC].completedAt).toBeGreaterThan(0);

    await toggleDone(ticked, OCC);
    const unticked = (await itemRepo.get('s'))!;
    expect(unticked.occurrences[OCC]).toMatchObject({ status: 'todo', completedAt: null });
    expect(occurrenceAt(unticked, OCC).status).toBe('todo');
  });

  it('erases a legacy override status when the occurrence status is written', async () => {
    const item = weeklyTask('s');
    item.recurrence!.overrides = { [OCC]: { status: 'doing', start: '2026-07-20T16:30' } };
    await itemRepo.create(item);
    const before = (await itemRepo.get('s'))!;

    // Legacy rows show the override status until something writes the occurrence state.
    expect(occurrenceAt(before, OCC).status).toBe('doing');

    await toggleDone(before, OCC);

    const after = (await itemRepo.get('s'))!;
    expect(after.occurrences[OCC]).toMatchObject({ status: 'done' });
    expect(after.recurrence!.overrides[OCC]).toEqual({ start: '2026-07-20T16:30' });
    expect(occurrenceAt(after, OCC).status).toBe('done');

    await toggleDone(after, OCC);
    const unticked = (await itemRepo.get('s'))!;
    expect(unticked.occurrences[OCC]).toMatchObject({ status: 'todo', completedAt: null });
    expect(occurrenceAt(unticked, OCC).status).toBe('todo');
  });

  it('ignores a draft recurrence rule when scoping to a single occurrence', async () => {
    await itemRepo.create(weeklyTask('s'));
    const stored = (await itemRepo.get('s'))!;
    const draft = {
      ...stored,
      recurrence: { ...stored.recurrence!, freq: 'monthly' as const, overrides: {} },
    };

    await updateRecurring(draft, 'occurrence', OCC, { title: 'Standup (retro)' });

    const after = (await itemRepo.get('s'))!;
    expect(after.recurrence?.freq).toBe('weekly');
    expect(after.recurrence?.overrides).toEqual({ [OCC]: { title: 'Standup (retro)' } });
  });

  it('reports whether it wrote anything', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    expect(await updateRecurring(before, 'occurrence', OCC, {})).toBe(false);
    expect(await updateRecurring(before, 'occurrence', OCC, { title: 'Standup (retro)' })).toBe(
      true,
    );
  });

  it('does not re-anchor the base start, end or urgency', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, fullPatch);

    const after = (await itemRepo.get('s'))!;
    expect(after.title).toBe('Standup');
    expect(after.start).toBe('2026-07-13T09:00');
    expect(after.end).toBe('2026-07-13T10:00');
    expect(after.allDay).toBe(false);
    expect(after.status).toBe('todo');
    expect(after.urgency).toBe('low');
    expect(after.importance).toBe('low');
    expect(after.tags).toEqual(['work']);
    expect(after.reminders).toEqual([{ id: 'r1', offsetMinutes: -10 }]);
    expect(after.data).toEqual(before.data);
    expect(after.recurrence).toEqual({
      ...before.recurrence,
      overrides: after.recurrence?.overrides,
    });
  });

  it('leaves every other occurrence of the series displaying the same values', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;
    const beforeOther = displayed(occurrenceAt(before, OTHER));

    await updateRecurring(before, 'occurrence', OCC, fullPatch);

    const after = (await itemRepo.get('s'))!;
    expect(displayed(occurrenceAt(after, OTHER))).toEqual(beforeOther);
    expect(displayed(occurrenceAt(after, '2026-07-13'))).toEqual(
      displayed(occurrenceAt(before, '2026-07-13')),
    );
    expect(displayed(occurrenceAt(after, OCC))).not.toEqual(displayed(occurrenceAt(before, OCC)));
  });

  it('keeps an existing override when a later edit changes another field', async () => {
    const item = weeklyTask('s');
    item.recurrence!.overrides = { [OCC]: { start: '2026-07-20T16:30' } };
    await itemRepo.create(item);
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, { title: 'Standup (retro)' });

    expect((await itemRepo.get('s'))!.recurrence?.overrides[OCC]).toEqual({
      start: '2026-07-20T16:30',
      title: 'Standup (retro)',
    });
  });

  it('writes nothing when the occurrence edit changes nothing', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, {});

    expect(await itemRepo.get('s')).toEqual(before);
    expect(useUiStore.getState().undoStack).toHaveLength(0);
  });

  it('keeps the occurrence date when an occurrence-scope patch changes only the time', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, { start: '2026-07-20T14:45' });

    const after = (await itemRepo.get('s'))!;
    expect(after.recurrence?.overrides[OCC]).toEqual({ start: '2026-07-20T14:45' });
    expect(after.start).toBe('2026-07-13T09:00');
    expect(occurrenceAt(after, OCC).start).toBe('2026-07-20T14:45');
  });

  it('restores the series on undo', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, fullPatch);
    expect(useUiStore.getState().undoStack).toHaveLength(1);

    await useUiStore.getState().undo();

    expect(await itemRepo.get('s')).toEqual(before);
  });

  it('keeps both overrides when two occurrence edits run concurrently', async () => {
    await itemRepo.create(weeklyTask('s'));
    const stale = (await itemRepo.get('s'))!;

    await Promise.all([
      updateRecurring(stale, 'occurrence', OCC, { title: 'Retro' }),
      updateRecurring(stale, 'occurrence', OTHER, { title: 'Planning' }),
    ]);

    const after = (await itemRepo.get('s'))!;
    expect(after.recurrence?.overrides).toEqual({
      [OCC]: { title: 'Retro' },
      [OTHER]: { title: 'Planning' },
    });
    expect(useUiStore.getState().undoStack).toHaveLength(2);

    expect(await useUiStore.getState().undo()).toBe(true);
    expect((await itemRepo.get('s'))!.recurrence?.overrides).toEqual({ [OCC]: { title: 'Retro' } });
    expect(await useUiStore.getState().undo()).toBe(true);
    expect((await itemRepo.get('s'))!.recurrence?.overrides).toEqual({});
  });

  it('still applies every field to the whole series for scope "all"', async () => {
    await itemRepo.create(weeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'all', OCC, fullPatch);

    const after = (await itemRepo.get('s'))!;
    expect(after.title).toBe('Standup (retro)');
    expect(after.start).toBe('2026-07-20T11:00');
    expect(after.urgency).toBe('high');
    expect(after.recurrence?.overrides).toEqual({});
  });
});

describe('updateRecurring (scope: future)', () => {
  const OCC = '2026-07-20';
  const WIDE = { from: new Date('2020-01-01T00:00:00'), to: new Date('2030-01-01T00:00:00') };

  function countedWeeklyTask(id: string): TaskItem {
    const item = weeklyTask(id);
    item.recurrence = { ...item.recurrence!, count: 10 };
    return item;
  }

  function occurrences(item: Item): string[] {
    return expandOccurrences(item, WIDE.from, WIDE.to).map((o) => o.occKey);
  }

  async function tailOf(): Promise<Item> {
    const items = await db.items.toArray();
    expect(items).toHaveLength(2);
    return items[0].id === 's' ? items[1] : items[0];
  }

  it('anchors the tail on the split day and keeps the series total', async () => {
    await itemRepo.create(countedWeeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'future', OCC, { title: 'Standup (retro)' });

    const tail = await tailOf();
    expect(tail.title).toBe('Standup (retro)');
    expect(tail.start).toBe('2026-07-20T09:00');
    expect(tail.recurrence?.count).toBe(9);
    const head = (await itemRepo.get('s'))!;
    expect(head.recurrence?.until).toBe('2026-07-19');
    const union = [...new Set([...occurrences(head), ...occurrences(tail)])];
    expect(union).toEqual(occurrences(before));
    expect(union).toHaveLength(10);
  });

  it('partitions per-occurrence state between head and tail for "this and future"', async () => {
    const item = countedWeeklyTask('s');
    item.occurrences = {
      '2026-07-13': { status: 'done', completedAt: 1 },
      '2026-07-20': { status: 'done', completedAt: 2 },
      '2026-07-27': { status: 'cancelled', completedAt: null },
    };
    await itemRepo.create(item);
    const stored = (await itemRepo.get('s'))!;

    await updateRecurring(stored, 'future', OCC, { title: 'Standup (retro)' });

    const head = (await itemRepo.get('s'))!;
    const tail = await tailOf();
    // The head keeps only what it can still expand; the tail carries its own states.
    expect(head.occurrences).toEqual({ '2026-07-13': { status: 'done', completedAt: 1 } });
    expect(tail.occurrences).toEqual({
      '2026-07-20': { status: 'done', completedAt: 2 },
      '2026-07-27': { status: 'cancelled', completedAt: null },
    });
    const headKeys = occurrences(head);
    const statusAt = (key: string) =>
      headKeys.includes(key)
        ? resolveOccurrenceStatus(head, key).status
        : resolveOccurrenceStatus(tail, key).status;
    for (const key of occurrences(stored)) {
      expect(statusAt(key)).toBe(resolveOccurrenceStatus(stored, key).status);
    }
  });

  it('persists an edited recurrence rule on the tail for "this and future"', async () => {
    await itemRepo.create(countedWeeklyTask('s'));
    const stored = (await itemRepo.get('s'))!;
    const edited: RecurrenceRule = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };

    await updateRecurring(stored, 'future', OCC, { title: 'Standup (retro)', recurrence: edited });

    const tail = await tailOf();
    expect(tail.recurrence).toEqual(edited);
    // The head keeps the pre-split rule, only bounded at the split.
    const head = (await itemRepo.get('s'))!;
    expect(head.recurrence?.freq).toBe('weekly');
    expect(head.recurrence?.until).toBe('2026-07-19');
  });

  it('applies a start the editor actually changed', async () => {
    await itemRepo.create(countedWeeklyTask('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'future', OCC, {
      title: 'Standup (retro)',
      start: '2026-07-21T11:00',
    });

    expect((await tailOf()).start).toBe('2026-07-21T11:00');
  });

  it('drops a tail end the patched start leaves behind', async () => {
    await itemRepo.create(countedWeeklyTask('s'));
    const stored = (await itemRepo.get('s'))!;

    // The editor sends start/end/dueAt back on every save; only `start` was actually edited, so
    // the shifted end (2026-07-20) is kept while the start moves to 2026-07-25.
    await updateRecurring(stored, 'future', OCC, {
      start: '2026-07-25T11:00',
      end: stored.end,
      dueAt: stored.dueAt,
    });

    const tail = await tailOf();
    expect(tail.start).toBe('2026-07-25T11:00');
    expect(tail.end).toBeNull();
    for (const item of await itemRepo.all()) {
      if (item.start && item.end) {
        expect(parseLocalDate(item.end)!.getTime()).toBeGreaterThanOrEqual(
          parseLocalDate(item.start)!.getTime(),
        );
      }
    }
  });

  it('writes no tail when the split lands past the series’ last occurrence', async () => {
    const item = countedWeeklyTask('s');
    // Weekly from 2026-07-13: the only occurrence is 2026-07-13, so 2026-07-20 is past the end.
    item.recurrence = { ...item.recurrence!, until: '2026-07-14' };
    await itemRepo.create(item);
    const before = (await itemRepo.get('s'))!;

    const written = await updateRecurring(before, 'future', OCC, { title: 'Standup (retro)' });

    expect(written).toBe(false);
    expect(await itemRepo.all()).toEqual([before]);
    expect(useUiStore.getState().undoStack).toHaveLength(0);
    const toasts = useUiStore.getState().toasts;
    expect(toasts[toasts.length - 1]?.message).toMatch(/no later occurrences/i);
    for (const persisted of await itemRepo.all()) {
      if (persisted.recurrence) expect(occurrences(persisted).length).toBeGreaterThan(0);
    }
  });

  /**
   * The editor's `seriesPatch` always sends `start`/`end`/`dueAt`, so a save with no date
   * edit hands the branch the stored dates back. Unless they are recognised as untouched,
   * they overwrite the tail's new anchor and the whole count fix silently loses occurrences.
   */
  it('keeps the tail on the split day when the patch repeats the stored dates', async () => {
    await itemRepo.create(countedWeeklyTask('s'));
    const stored = (await itemRepo.get('s'))!;
    const seriesPatchOf = (draft: Item): ItemPatch => ({
      title: draft.title,
      notes: draft.notes,
      status: draft.status,
      urgency: draft.urgency,
      importance: draft.importance,
      tags: draft.tags,
      listId: draft.listId,
      checklist: draft.checklist,
      allDay: draft.allDay,
      start: draft.start,
      end: draft.end,
      dueAt: draft.dueAt,
      reminders: draft.reminders,
      data: draft.data,
      recurrence: draft.recurrence,
    });

    await updateRecurring(stored, 'future', OCC, {
      ...seriesPatchOf(stored),
      title: 'Standup (retro)',
    });

    const tail = await tailOf();
    expect(tail.start).toBe('2026-07-20T09:00');
    expect(tail.end).toBe('2026-07-20T10:00');
    expect(tail.dueAt).toBe('2026-07-20T09:00');
    // An unchanged rule must not replace the split's count-adjusted tail rule.
    expect(tail.recurrence?.count).toBe(9);
    const head = (await itemRepo.get('s'))!;
    expect(head.start).toBe('2026-07-13T09:00');
    expect(head.end).toBe('2026-07-13T10:00');
    expect(head.dueAt).toBe('2026-07-13T09:00');
    const union = [...occurrences(head), ...occurrences(tail)].sort();
    expect(union).toEqual(occurrences(stored));
    expect(union).toHaveLength(10);
  });

  it('leaves the head untouched and applies the patch only to the tail', async () => {
    await itemRepo.create(countedWeeklyTask('s'));
    const before = (await itemRepo.get('s'))!;
    // The editor hands over the already-patched draft as `item`, not the persisted row.
    const draft: Item = { ...before, title: 'Standup (retro)', notes: 'retro notes' };

    await updateRecurring(draft, 'future', OCC, { title: draft.title, notes: draft.notes });

    const head = (await itemRepo.get('s'))!;
    expect(head.title).toBe('Standup');
    expect(head.notes).toBe('base notes');
    const tail = await tailOf();
    expect(tail.title).toBe('Standup (retro)');
    expect(tail.notes).toBe('retro notes');
  });

  it('leaves every occurrence before the split unchanged', async () => {
    await itemRepo.create(countedWeeklyTask('s'));
    const before = (await itemRepo.get('s'))!;
    const pastKey = '2026-07-13';
    const past = displayed(occurrenceAt(before, pastKey));
    const draft: Item = { ...before, title: 'Standup (retro)' };

    await updateRecurring(draft, 'future', OCC, { title: draft.title });

    const head = (await itemRepo.get('s'))!;
    expect(displayed(occurrenceAt(head, pastKey))).toEqual(past);
  });

  it('pushes one undo entry that restores the original and removes the created tail', async () => {
    await itemRepo.create(countedWeeklyTask('s'));
    const before = (await itemRepo.get('s'))!;
    const beforeAll = await itemRepo.all();
    const draft: Item = { ...before, title: 'Standup (retro)' };

    await updateRecurring(draft, 'future', OCC, { title: draft.title });
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    expect(await itemRepo.all()).toHaveLength(2);

    expect(await useUiStore.getState().undo()).toBe(true);

    expect(await itemRepo.all()).toEqual(beforeAll);
  });

  it('patches the row instead of splitting when the stored row has no recurrence', async () => {
    await itemRepo.create(
      normalizeItem({
        ...createItem({
          kind: 'task',
          title: 'Plain',
          start: '2026-07-13T09:00',
          end: '2026-07-13T10:00',
        }),
        id: 'p',
      }),
    );
    const before = (await itemRepo.get('p'))!;
    expect(before.recurrence).toBeNull();
    // The editor shape: a draft carrying a newly added rule, plus a series patch that (like the
    // editor's) does not repeat the rule.
    const draft: Item = {
      ...before,
      title: 'Plain (weekly)',
      recurrence: {
        freq: 'weekly',
        interval: 1,
        weekStartsOn: 1,
        exceptions: [],
        overrides: {},
      },
    };

    await updateRecurring(draft, 'future', '2026-07-13', { title: 'Plain (weekly)' });

    const after = await itemRepo.all();
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe('p');
    expect(after[0].title).toBe('Plain (weekly)');
    expect(after[0].recurrence?.freq).toBe('weekly');
    expect(useUiStore.getState().undoStack).toHaveLength(1);

    expect(await useUiStore.getState().undo()).toBe(true);

    const undone = await itemRepo.all();
    expect(undone).toHaveLength(1);
    expect(undone[0].id).toBe('p');
    expect(undone[0].title).toBe('Plain');
    expect(undone[0].recurrence).toBeNull();
  });
});

describe('updateRecurring (scope: occurrence) resolved ranges', () => {
  const OCC = '2026-07-20';
  const OTHER = '2026-07-27';

  function allDaySeries(id: string): Item {
    const item = normalizeItem({
      ...createItem({
        kind: 'event',
        title: 'Conference',
        start: '2026-07-13',
        end: '2026-07-13',
        allDay: true,
      }),
      id,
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

  function rangeOf(occ: Occurrence): { from: number; to: number } {
    expect(occ.end).not.toBeNull();
    return {
      from: parseLocalDate(occ.start)!.getTime(),
      to: parseLocalDate(occ.end!)!.getTime(),
    };
  }

  it('moves the end with an occurrence the editor moved to another day', async () => {
    await itemRepo.create(allDaySeries('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, { start: '2026-07-15' });

    const after = (await itemRepo.get('s'))!;
    expect(displayed(occurrenceAt(after, OCC))).toMatchObject({
      start: '2026-07-15',
      end: '2026-07-15',
    });
    expect(displayed(occurrenceAt(after, OTHER))).toMatchObject({
      start: '2026-07-27',
      end: '2026-07-27',
    });
  });

  it('keeps the range ordered when one occurrence is switched off all-day', async () => {
    await itemRepo.create(allDaySeries('s'));
    const before = (await itemRepo.get('s'))!;

    await updateRecurring(before, 'occurrence', OCC, { start: '2026-07-20T09:00', allDay: false });

    const after = (await itemRepo.get('s'))!;
    const moved = occurrenceAt(after, OCC);
    expect(moved.allDay).toBe(false);
    expect(moved.start).toBe('2026-07-20T09:00');
    expect(rangeOf(moved).to).toBeGreaterThanOrEqual(rangeOf(moved).from);
    expect(occurrenceAt(after, OTHER)).toMatchObject({
      start: '2026-07-27',
      end: '2026-07-27',
      allDay: true,
    });
  });
});

describe('pruneItemReminders', () => {
  const NOW = Date.now();

  /** Dated today, so `upcomingReminders` has an occurrence to hang an absolute off. */
  function snoozed(id: string, reminders: Reminder[]): Item {
    return normalizeItem({
      ...createItem({ kind: 'task', title: id, start: formatISODate(new Date()) }),
      id,
      reminders,
    });
  }

  /** The row minus the two fields the prune pass is allowed to touch. */
  function otherFields(item: Item): Omit<Item, 'reminders' | 'updatedAt'> {
    const { reminders: _pruned, updatedAt: _written, ...rest } = item;
    return rest;
  }

  it('drops the expired snoozes of an item and keeps its relative and pending reminders', async () => {
    await itemRepo.create(
      snoozed('s', [
        { id: 'rel', offsetMinutes: -10 },
        { id: 'past', absolute: NOW - 2 * 24 * 60 * 60_000, label: 'Snoozed 10m' },
        { id: 'pending', absolute: NOW + 10 * 60_000, label: 'Snoozed 10m' },
      ]),
    );
    const before = (await itemRepo.get('s'))!;

    const pruned = await pruneItemReminders(NOW);

    expect(pruned).toBe(1);
    const after = (await itemRepo.get('s'))!;
    expect(after.reminders.map((r) => r.id)).toEqual(['rel', 'pending']);
    // Nothing else on the row moved, and the machine pass leaves no user-facing trace.
    expect(otherFields(after)).toEqual(otherFields(before));
    expect(after.history).toEqual(before.history);
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('writes nothing when no item holds an expired absolute', async () => {
    await itemRepo.createMany([
      snoozed('relative', [{ id: 'rel', offsetMinutes: -10 }]),
      snoozed('pending', [{ id: 'future', absolute: NOW + 60_000 }]),
      snoozed('empty', []),
    ]);
    const before = await itemRepo.all();

    expect(await pruneItemReminders(NOW)).toBe(0);
    expect(await itemRepo.all()).toEqual(before);
    // An unchanged `updatedAt` proves the pass did not rewrite rows that needed no prune,
    // which is what keeps the boot pass to a single read plus at most one bulk write.
    for (const item of await itemRepo.all()) {
      const prior = before.find((b) => b.id === item.id)!;
      expect(item.updatedAt).toBe(prior.updatedAt);
    }
  });

  it('keeps a snooze that is past but still inside the delivery lookback', async () => {
    await itemRepo.create(snoozed('s', [{ id: 'missed', absolute: NOW - 5 * 60_000 }]));

    expect(await pruneItemReminders(NOW, 24 * 60 * 60_000)).toBe(0);
    expect((await itemRepo.get('s'))!.reminders.map((r) => r.id)).toEqual(['missed']);

    // Once it is older than any tick can still deliver, the next pass reclaims it.
    expect(await pruneItemReminders(NOW)).toBe(1);
    expect((await itemRepo.get('s'))!.reminders).toEqual([]);
  });

  it('keeps the 60-minute snooze a delivered 10-minute snooze once destroyed', async () => {
    // The reported regression: 10m snooze → it fires (reminderLog row written) → 60m snooze →
    // reload. Ranking by soonness alone kept the fired row and deleted the pending request.
    const firedAt = NOW - 10 * 60_000;
    await reminderLogRepo.record('ab', '2026-07-20::fired', firedAt);
    await itemRepo.create(
      snoozed('ab', [
        { id: 'fired', absolute: firedAt, label: 'Snoozed 10m' },
        { id: 'owed', absolute: NOW + 50 * 60_000, label: 'Snoozed 60m' },
      ]),
    );

    await pruneItemReminders(NOW, 24 * 60 * 60_000);

    // Nothing is deleted: the fired row can never fire again anyway, and the pending row is
    // the one the user is still owed.
    const after = (await itemRepo.get('ab'))!;
    expect(after.reminders.map((r) => r.id)).toEqual(['fired', 'owed']);

    // And the pending request is still reachable by a tick, at its own timestamp.
    const scheduled = upcomingReminders(
      [after],
      new Date(NOW - 24 * 60 * 60_000),
      new Date(NOW + 50 * 60_000),
    ).filter((entry) => entry.reminder.id === 'owed');
    expect(scheduled.map((entry) => entry.fireAt)).toEqual([NOW + 50 * 60_000]);
  });

  it('reclaims a row the delivery window can no longer reach, from a two-snooze stack', async () => {
    await itemRepo.create(
      snoozed('stale', [
        { id: 'fired', absolute: NOW - 10 * 60_000, label: 'Snoozed 10m' },
        { id: 'owed', absolute: NOW + 50 * 60_000, label: 'Snoozed 60m' },
      ]),
    );

    // A day later the 10-minute row is outside every tick's lookback, so only it goes.
    expect(await pruneItemReminders(NOW + 24 * 60 * 60_000, 24 * 60 * 60_000)).toBe(1);
    expect((await itemRepo.get('stale'))!.reminders.map((r) => r.id)).toEqual(['owed']);
  });
});

describe('updateOccurrence (non-recurring)', () => {
  async function seed(id: string): Promise<Item> {
    const item = normalizeItem({
      ...createItem({
        kind: 'task',
        title: 'Timed',
        start: '2026-07-20T09:00',
        end: '2026-07-20T10:00',
        notes: 'original',
      }),
      id,
    });
    item.recurrence = null;
    await itemRepo.create(item);
    return item;
  }

  it('applies start, end and notes for a non-recurring item', async () => {
    const item = await seed('nr');

    await updateOccurrence(item, '2026-07-20', {
      start: '2026-07-21T09:00',
      end: '2026-07-21T10:30',
      notes: 'moved',
    });

    const stored = (await itemRepo.get('nr'))!;
    expect(stored.start).toBe('2026-07-21T09:00');
    expect(stored.end).toBe('2026-07-21T10:30');
    expect(stored.notes).toBe('moved');
  });

  it('leaves omitted fields unchanged', async () => {
    const item = await seed('nr-partial');

    await updateOccurrence(item, '2026-07-20', { start: '2026-07-21T09:00' });

    const stored = (await itemRepo.get('nr-partial'))!;
    expect(stored.start).toBe('2026-07-21T09:00');
    expect(stored.end).toBe('2026-07-20T10:00');
    expect(stored.notes).toBe('original');
  });

  it('clears end when the patch explicitly passes null', async () => {
    const item = await seed('nr-clear');

    await updateOccurrence(item, '2026-07-20', { end: null });

    const stored = (await itemRepo.get('nr-clear'))!;
    expect(stored.end).toBeNull();
    expect(stored.start).toBe('2026-07-20T09:00');
  });
});

describe('addShoppingItem merge', () => {
  const shop = (
    title: string,
    quantity = 1,
    unit?: string,
    purchased = false,
    listId: string | null = 'l1',
  ): ShoppingItem =>
    createItem({
      kind: 'shopping',
      title,
      listId,
      data: { quantity, unit, purchased },
    }) as ShoppingItem;
  const shoppingRows = async () =>
    (await itemRepo.all()).filter((i) => i.kind === 'shopping') as ShoppingItem[];

  it('merges normalized title+unit on same list, adds qty, undo restores', async () => {
    const seed = shop('Milk', 2, 'L');
    await itemRepo.create(seed);
    const res = await addShoppingItem(shop('  MILK ', 3, 'l'));
    expect(res.merged).toBe(true);
    const rows = await shoppingRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(seed.id);
    expect(rows[0].data).toMatchObject({ quantity: 5, purchased: false });
    const toast = useUiStore.getState().toasts.find((t) => t.actionLabel === 'Undo');
    expect(toast).toBeDefined();
    await toast!.onAction?.();
    expect((await shoppingRows())[0].data.quantity).toBe(2);
  });

  it('unit mismatch and archived matches stay separate', async () => {
    await itemRepo.create(shop('Milk', 2, 'l'));
    expect((await addShoppingItem(shop('Milk', 500, 'ml'))).merged).toBe(false);
    expect(await shoppingRows()).toHaveLength(2);
    const archived = shop('Eggs', 1);
    await itemRepo.create({ ...archived, archivedAt: Date.now() });
    expect((await addShoppingItem(shop('Eggs', 1))).merged).toBe(false);
    expect((await shoppingRows()).filter((i) => i.title === 'Eggs')).toHaveLength(2);
  });

  it('purchased match becomes add-again (unpurchase + qty add)', async () => {
    await itemRepo.create(shop('Bread', 1, undefined, true));
    const res = await addShoppingItem(shop('bread', 2, undefined, false));
    expect(res.merged).toBe(true);
    const rows = await shoppingRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toMatchObject({ quantity: 3, purchased: false });
  });
});

describe('cloneItem (#183)', () => {
  it('keeps fields, resets status/completion/history, copies subtasks remapped, one undo', async () => {
    const parent = task('p1', 'Plan');
    parent.status = 'done';
    parent.completedAt = 123;
    parent.tags = ['work'];
    parent.listId = 'L1';
    parent.checklist = [{ id: 'c1', text: 'step', done: true }];
    parent.reminders = [{ id: 'r1', offsetMinutes: -10 }];
    parent.recurrence = {
      freq: 'weekly',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };
    parent.occurrences = { '2026-07-13': { status: 'done', completedAt: 1 } };
    parent.history = [
      { id: 'h1', timestamp: 1, field: 'Status', oldValue: 'todo', newValue: 'done', user: 'User' },
    ];
    await itemRepo.createMany([parent, task('c1', 'Sub', 'p1'), task('g1', 'Deep', 'c1')]);
    const clone = await cloneItem(parent);
    expect(clone.id).not.toBe('p1');
    expect(clone).toMatchObject({
      title: 'Plan',
      status: 'todo',
      completedAt: null,
      listId: 'L1',
      tags: ['work'],
      checklist: parent.checklist,
      reminders: parent.reminders,
      recurrence: parent.recurrence,
    });
    expect(clone.history).toEqual([]);
    expect(clone.occurrences).toEqual({});
    const copies = await itemRepo.children(clone.id);
    expect(copies.map((c) => c.title)).toEqual(['Sub']);
    expect(copies[0].parentId).toBe(clone.id);
    expect((await itemRepo.children(copies[0].id)).map((c) => c.title)).toEqual(['Deep']);
    expect((await itemRepo.get('p1'))!.status).toBe('done');
    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Duplicate “Plan”']);
    await useUiStore.getState().undo();
    expect(await itemRepo.all()).toHaveLength(3);
  });

  it('resets shopping purchased; keeps note pin; descendants excludable', async () => {
    const shopItem = {
      ...createItem({ kind: 'shopping', title: 'Milk' }),
      id: 's1',
    } as ShoppingItem;
    shopItem.data = { quantity: 2, unit: 'L', purchased: true };
    shopItem.status = 'done';
    await itemRepo.create(shopItem);
    const shopClone = await cloneItem(shopItem);
    expect(shopClone.data).toMatchObject({ quantity: 2, unit: 'L', purchased: false });
    expect(shopClone.status).toBe('todo');
    const note = {
      ...createItem({ kind: 'note', title: 'N', data: { pinned: true } }),
      id: 'n1',
    } as Item;
    await itemRepo.create(note);
    await itemRepo.create(task('x1', 'Kid', 'n1'));
    const noteClone = await cloneItem(note, { includeDescendants: false });
    expect((noteClone as Extract<Item, { kind: 'note' }>).data.pinned).toBe(true);
    expect(await itemRepo.children(noteClone.id)).toHaveLength(0);
  });
});

describe('quota failures (#49)', () => {
  function quotaError() {
    return new DOMException('storage full', 'QuotaExceededError');
  }

  it('create: quota toast, no undo entry, item absent on re-read, error rethrown', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(itemRepo, 'create').mockRejectedValue(quotaError());
    const item = createItem({ kind: 'task', title: 'Quota task' });

    await expect(createItemPersisted(item)).rejects.toMatchObject({
      name: 'QuotaExceededError',
    });

    expect(useUiStore.getState().undoStack).toEqual([]);
    const toasts = useUiStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ message: QUOTA_MESSAGE, tone: 'error' });
    expect(await itemRepo.get(item.id)).toBeUndefined();
  });

  it('update: quota toast, no undo entry, stored row unchanged', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const item = createItem({ kind: 'task', title: 'Stored' });
    await itemRepo.create(item);
    const before = (await itemRepo.get(item.id))!;
    vi.spyOn(itemRepo, 'updateAtomic').mockRejectedValue(quotaError());

    await expect(patchItem(item.id, { title: 'Renamed' })).rejects.toMatchObject({
      name: 'QuotaExceededError',
    });

    expect(useUiStore.getState().undoStack).toEqual([]);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(QUOTA_MESSAGE);
    expect(await itemRepo.get(item.id)).toEqual(before);
  });

  it('delete: quota toast, no undo entry, item still stored', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await itemRepo.create(task('qd', 'Keep me'));
    const stored = (await itemRepo.get('qd'))!;
    vi.spyOn(itemRepo, 'removeWithChildren').mockRejectedValue(quotaError());

    await expect(deleteItem(stored)).rejects.toMatchObject({ name: 'QuotaExceededError' });

    expect(useUiStore.getState().undoStack).toEqual([]);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(QUOTA_MESSAGE);
    expect(await itemRepo.get('qd')).toEqual(stored);
  });

  it('non-quota failures keep existing behaviour: rethrow, no quota toast, no undo', async () => {
    vi.spyOn(itemRepo, 'create').mockRejectedValue(new Error('boom'));
    const item = createItem({ kind: 'task', title: 'Boom task' });

    await expect(createItemPersisted(item)).rejects.toThrow('boom');

    expect(useUiStore.getState().undoStack).toEqual([]);
    expect(useUiStore.getState().toasts).toEqual([]);
    expect(await itemRepo.get(item.id)).toBeUndefined();
  });
});

describe('rescheduleToDay (#114)', () => {
  async function seed(f: Partial<Parameters<typeof createItem>[0]>): Promise<Item> {
    const { kind = 'event', title = 'Item', ...rest } = f;
    const item = createItem({ kind, title, ...rest });
    await itemRepo.replaceAll([item]);
    useUiStore.getState().clearUndo();
    return item;
  }
  const get = async (item: Item) => (await itemRepo.get(item.id))!;
  const occOn = (s: Item, key: string) =>
    expandOccurrences(s, parseLocalDate(key)!, parseLocalDate(key)!).map((o) => [o.start, o.end]);
  const timed = { start: '2026-08-10T09:00', end: '2026-08-10T10:30', allDay: false } as const;
  it('timed preserves duration+time-of-day; one Undo restores', async () => {
    const item = await seed(timed);
    expect(await rescheduleToDay({ dragType: 'item', item }, '2026-08-13')).toBe(true);
    const s = await get(item);
    expect(s.start).toBe('2026-08-13T09:00');
    expect(s.end).toBe('2026-08-13T10:30');
    expect(s.dueAt).toBe('2026-08-13T09:00');
    expect(s.history.length).toBeGreaterThan(0);
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    await useUiStore.getState().undo();
    const r = await get(item);
    expect(r.start).toBe('2026-08-10T09:00');
    expect(r.end).toBe('2026-08-10T10:30');
  });
  it('all-day keeps date-only shape and a null end', async () => {
    const item = await seed({ kind: 'task', start: '2026-08-10', allDay: true });
    expect(await rescheduleToDay({ dragType: 'item', item }, '2026-08-12')).toBe(true);
    const s = await get(item);
    expect(s.start).toBe('2026-08-12');
    expect(s.end).toBeNull();
    expect(s.dueAt).toBe('2026-08-12');
    expect(s.allDay).toBe(true);
  });
  it('recurring moves only the dragged occurrence via an override', async () => {
    const item = await seed({
      title: 'Weekly sync',
      start: '2026-08-10T09:00',
      end: '2026-08-10T10:00',
      allDay: false,
      recurrence: { freq: 'weekly', interval: 1, weekStartsOn: 1, exceptions: [], overrides: {} },
    });
    expect(
      await rescheduleToDay(
        {
          dragType: 'item',
          item,
          occurrenceKey: '2026-08-17',
          occStart: '2026-08-17T09:00',
          occEnd: '2026-08-17T10:00',
          occAllDay: false,
        },
        '2026-08-19',
      ),
    ).toBe(true);
    const s = await get(item);
    expect(s.start).toBe('2026-08-10T09:00');
    expect(s.recurrence?.overrides['2026-08-17']).toEqual({
      start: '2026-08-19T09:00',
      end: '2026-08-19T10:00',
    });
    expect(occOn(s, '2026-08-19')).toEqual([['2026-08-19T09:00', '2026-08-19T10:00']]);
    expect(occOn(s, '2026-08-17').some(([start]) => dateKeyOf(start) === '2026-08-17')).toBe(false);
  });
  it('same-day writes nothing (no history/undo); bad dest/dateless refused', async () => {
    const item = await seed({ ...timed, end: '2026-08-10T10:00' });
    expect(await rescheduleToDay({ dragType: 'item', item }, '2026-08-10')).toBe(false);
    const s = await get(item);
    expect(s.start).toBe('2026-08-10T09:00');
    expect(s.history).toEqual([]);
    expect(useUiStore.getState().undoStack).toEqual([]);
    const dateless = await seed({ kind: 'task', title: 'No date' });
    expect(await rescheduleToDay({ dragType: 'item', item: dateless }, '2026-08-15')).toBe(false);
    expect(await rescheduleToDay({ dragType: 'item', item }, 'not-a-date')).toBe(false);
  });
  it('agenda row drag with effective occ bounds moves an override occurrence (#114 Part B)', async () => {
    const item = await seed({
      title: 'Weekly sync',
      start: '2026-08-10T09:00',
      end: '2026-08-10T10:00',
      allDay: false,
      recurrence: { freq: 'weekly', interval: 1, weekStartsOn: 1, exceptions: [], overrides: {} },
    });
    // ItemCard passes effective bounds; srcStart drives the delta, occKey picks the override.
    expect(
      await rescheduleToDay(
        {
          dragType: 'item',
          item,
          occurrenceKey: '2026-08-17',
          occStart: '2026-08-17T09:00',
          occEnd: '2026-08-17T10:00',
          occAllDay: false,
        },
        '2026-08-21',
      ),
    ).toBe(true);
    const s = await get(item);
    expect(s.start).toBe('2026-08-10T09:00');
    expect(s.recurrence?.overrides['2026-08-17']).toEqual({
      start: '2026-08-21T09:00',
      end: '2026-08-21T10:00',
    });
  });
});

describe('moveItemToList (#114 Part B)', () => {
  it('moves to a list (one undo entry), then to Inbox as null', async () => {
    const item = createItem({ kind: 'task', title: 'Movable' });
    await itemRepo.replaceAll([item]);
    useUiStore.getState().clearUndo();
    expect(await moveItemToList(item, 'list-1')).toBe(true);
    expect((await itemRepo.get(item.id))!.listId).toBe('list-1');
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    await useUiStore.getState().undo();
    expect((await itemRepo.get(item.id))!.listId).toBeNull();
    expect(await moveItemToList(item, 'inbox')).toBe(false); // already inbox (null): no write
    expect(await moveItemToList(item, 'list-1')).toBe(true);
    expect(await moveItemToList(item, 'inbox')).toBe(true);
    expect((await itemRepo.get(item.id))!.listId).toBeNull();
  });
  it('same-target drop writes nothing (no history/undo)', async () => {
    const item = createItem({ kind: 'task', title: 'Stationary', listId: 'list-1' });
    await itemRepo.replaceAll([item]);
    useUiStore.getState().clearUndo();
    expect(await moveItemToList(item, 'list-1')).toBe(false);
    const s = (await itemRepo.get(item.id))!;
    expect(s.listId).toBe('list-1');
    expect(s.history).toEqual([]);
    expect(useUiStore.getState().undoStack).toEqual([]);
  });
});
