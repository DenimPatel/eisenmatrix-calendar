import { newId } from '@/lib/id';
import { coerceItemShape, coerceRecurrence, isPlainObject } from '@/lib/itemValidation';
import { MAX_HISTORY, type BaseItem, type Item, type ItemKind, type Priority } from '@/types';

export function defaultDataFor(kind: ItemKind): Item['data'] {
  switch (kind) {
    case 'task':
      return {};
    case 'event':
      return {};
    case 'habit':
      return {
        target: { count: 1, per: 'day' },
        streak: { current: 0, best: 0, lastAt: null },
      };
    case 'goal':
      return { metric: { type: 'binary' }, horizon: 'month' };
    case 'bill':
      return { amount: 0, currency: 'USD', payee: '', autopay: false, payments: {} };
    case 'shopping':
      return { quantity: 1, purchased: false };
    case 'note':
      return { pinned: false };
  }
}

function defaultRecurrenceFor(kind: ItemKind): BaseItem['recurrence'] {
  if (kind !== 'habit') return null;
  return { freq: 'daily', interval: 1, weekStartsOn: 1, exceptions: [], overrides: {} };
}

/**
 * Recursively fill nested default objects so a partial payload cannot drop a
 * required field. Non-object defaults are kept unless the payload supplies a
 * defined value; `null` is replaced only where the default is an object.
 */
function mergeDefaults<T>(defaults: T, value: unknown): T {
  if (!isPlainObject(defaults)) {
    return (value === undefined ? defaults : value) as T;
  }
  const source = isPlainObject(value) ? value : {};
  const merged: Record<string, unknown> = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    merged[key] = mergeDefaults(fallback, source[key]);
  }
  for (const [key, provided] of Object.entries(source)) {
    if (!(key in merged) && provided !== undefined) merged[key] = provided;
  }
  return merged as T;
}

export interface CreateItemOptions {
  kind: ItemKind;
  title?: string;
  notes?: string;
  status?: BaseItem['status'];
  urgency?: Priority;
  importance?: Priority;
  start?: string | null;
  end?: string | null;
  allDay?: boolean;
  dueAt?: string | null;
  recurrence?: BaseItem['recurrence'];
  listId?: string | null;
  parentId?: string | null;
  tags?: string[];
  reminders?: BaseItem['reminders'];
  checklist?: BaseItem['checklist'];
  order?: number;
  data?: Partial<Item['data']>;
}

export function createItem(options: CreateItemOptions): Item {
  const now = Date.now();
  const base = {
    id: newId(),
    kind: options.kind,
    title: options.title ?? '',
    notes: options.notes ?? '',
    status: options.status ?? 'todo',
    urgency: options.urgency ?? 'low',
    importance: options.importance ?? 'low',
    start: options.start ?? null,
    end: options.end ?? null,
    allDay: options.allDay ?? true,
    dueAt: options.dueAt ?? options.start ?? null,
    recurrence: options.recurrence ?? defaultRecurrenceFor(options.kind),
    tags: options.tags ?? [],
    listId: options.listId ?? null,
    parentId: options.parentId ?? null,
    order: options.order ?? 0,
    reminders: options.reminders ?? [],
    checklist: options.checklist ?? [],
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    archivedAt: null,
    history: [],
    occurrences: {},
    data: mergeDefaults(defaultDataFor(options.kind), options.data),
  } as Item;
  return base;
}

/** Whether an item kind is schedulable on the calendar by default. */
export function isScheduledKind(kind: ItemKind): boolean {
  return kind === 'task' || kind === 'event' || kind === 'bill';
}

export function isRecurringKind(kind: ItemKind): boolean {
  return kind === 'habit' || kind === 'bill';
}

function normalizeRecurrence(value: unknown): BaseItem['recurrence'] {
  const result = coerceRecurrence(value);
  return result.ok ? result.rule : null;
}

/** Coerce a partial/imported item into a fully-formed Item without losing fields. */
export function normalizeItem(partial: Partial<Item>): Item {
  const shape = coerceItemShape(partial);
  const kind = shape.kind;
  const base = createItem({
    kind,
    title: partial.title ?? '',
    notes: partial.notes ?? '',
    status: shape.status,
    urgency: shape.urgency,
    importance: shape.importance,
    start: partial.start ?? null,
    end: partial.end ?? null,
    allDay: partial.allDay ?? true,
    dueAt: partial.dueAt ?? null,
    listId: partial.listId ?? null,
    parentId: partial.parentId ?? null,
    tags: shape.tags,
    reminders: shape.reminders,
    checklist: shape.checklist,
    order: partial.order ?? 0,
  });
  return {
    ...base,
    ...partial,
    id: partial.id ?? base.id,
    kind,
    status: shape.status,
    urgency: shape.urgency,
    importance: shape.importance,
    tags: shape.tags,
    reminders: shape.reminders,
    checklist: shape.checklist,
    recurrence: normalizeRecurrence(partial.recurrence),
    createdAt: partial.createdAt ?? base.createdAt,
    updatedAt: partial.updatedAt ?? base.updatedAt,
    completedAt: partial.completedAt ?? null,
    archivedAt: partial.archivedAt ?? null,
    history: Array.isArray(partial.history) ? partial.history.slice(-MAX_HISTORY) : [],
    occurrences: shape.occurrences,
    data: mergeDefaults(defaultDataFor(kind), partial.data),
  } as Item;
}
