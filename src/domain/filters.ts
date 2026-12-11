import { addDays, dateKeyOf, formatISODate, parseLocalDate } from '@/lib/date';
import { newId } from '@/lib/id';
import type { Filters } from '@/store/useUiStore';
import type { Item, ItemKind, ItemStatus, Priority, SavedFilterView } from '@/types';
import { ITEM_KINDS, ITEM_STATUSES } from '@/types';
import { expandOccurrences } from './recurrence';

export type DatePreset = 'overdue' | 'today' | 'week' | 'nodate';

const KINDS: ReadonlySet<string> = new Set(ITEM_KINDS);
const STATUSES: ReadonlySet<string> = new Set(ITEM_STATUSES);
const PRIORITIES: ReadonlySet<string> = new Set(['high', 'low'] satisfies Priority[]);
const DATE_PRESETS: ReadonlySet<string> = new Set(['overdue', 'today', 'week', 'nodate']);

export function cloneFilters(filters: Filters): Filters {
  return {
    ...filters,
    kinds: [...filters.kinds],
    statuses: [...filters.statuses],
    priorities: [...filters.priorities],
    tags: [...filters.tags],
  };
}

function stringSubset(value: unknown, allowed: ReadonlySet<string>): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && allowed.has(entry) && !out.includes(entry)) out.push(entry);
  }
  return out;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && entry !== '' && !out.includes(entry)) out.push(entry);
  }
  return out;
}

export function normalizeFilters(value: unknown): Filters {
  const raw: Record<string, unknown> =
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const datePreset =
    typeof raw.datePreset === 'string' && DATE_PRESETS.has(raw.datePreset)
      ? (raw.datePreset as Filters['datePreset'])
      : null;
  return {
    search: typeof raw.search === 'string' ? raw.search : '',
    kinds: stringSubset(raw.kinds, KINDS) as ItemKind[],
    statuses: stringSubset(raw.statuses, STATUSES) as ItemStatus[],
    priorities: stringSubset(raw.priorities, PRIORITIES) as Priority[],
    listId: typeof raw.listId === 'string' && raw.listId !== '' ? raw.listId : null,
    tags: stringList(raw.tags),
    datePreset,
  };
}

export function normalizeSavedFilters(value: unknown): SavedFilterView[] {
  if (!Array.isArray(value)) return [];
  const out: SavedFilterView[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : '';
    if (!name || !id || seenIds.has(id) || seenNames.has(name)) continue;
    seenIds.add(id);
    seenNames.add(name);
    out.push({ id, name, filters: normalizeFilters(raw.filters) });
  }
  return out;
}

export function upsertSavedFilter(
  views: SavedFilterView[],
  name: string,
  filters: Filters,
): SavedFilterView[] {
  const trimmed = name.trim();
  if (!trimmed) return views;
  const copy = cloneFilters(filters);
  const index = views.findIndex((view) => view.name === trimmed);
  if (index >= 0) {
    const next = views.slice();
    next[index] = { ...views[index], filters: copy };
    return next;
  }
  return [...views, { id: newId(), name: trimmed, filters: copy }];
}

export const DEFAULT_FILTERS: Filters = {
  search: '',
  kinds: [],
  statuses: [],
  priorities: [],
  listId: null,
  tags: [],
  datePreset: null,
};

/** Priority dimension: high when urgent or important, otherwise low. */
export function itemPriority(item: Pick<Item, 'urgency' | 'importance'>): Priority {
  return item.urgency === 'high' || item.importance === 'high' ? 'high' : 'low';
}

function shiftKey(key: string, days: number): string {
  const date = parseLocalDate(key);
  return date ? formatISODate(addDays(date, days)) : key;
}

/**
 * Local date key a raw item is judged by: for recurring items the next
 * occurrence start in [today-60d, today+7d] (else the latest in that window),
 * otherwise dueAt ?? start. Undefined when the item has no usable date.
 */
export function itemDateKey(item: Item, todayKey: string): string | undefined {
  if (item.recurrence) {
    try {
      const today = parseLocalDate(todayKey);
      if (!today) return undefined;
      const occs = expandOccurrences(item, addDays(today, -60), addDays(today, 7));
      const next = occs.find((o) => (dateKeyOf(o.start) ?? o.occKey) >= todayKey);
      const pick = next ?? occs[occs.length - 1];
      return pick ? (dateKeyOf(pick.start) ?? pick.occKey) : undefined;
    } catch {
      return undefined;
    }
  }
  return dateKeyOf(item.dueAt ?? item.start) ?? undefined;
}

export function matchesFilters(
  item: Item,
  filters: Filters,
  occKey: string | undefined,
  todayKey: string,
): boolean {
  if (filters.kinds.length && !filters.kinds.includes(item.kind)) return false;
  if (filters.statuses.length && !filters.statuses.includes(item.status)) return false;
  if (filters.priorities.length && !filters.priorities.includes(itemPriority(item))) return false;
  if (!filters.tags.every((tag) => item.tags.includes(tag))) return false;
  if (!filters.datePreset) return true;
  const dk = occKey ?? itemDateKey(item, todayKey);
  if (filters.datePreset === 'nodate') return dk === undefined;
  if (dk === undefined) return false;
  if (filters.datePreset === 'today') return dk === todayKey;
  if (filters.datePreset === 'week') return dk >= todayKey && dk <= shiftKey(todayKey, 6);
  return dk < todayKey && item.status !== 'done' && item.status !== 'cancelled';
}

/** Active facet selections (excludes search/listId, which have their own controls). */
export function countActiveFilters(filters: Filters): number {
  return (
    filters.kinds.length +
    filters.statuses.length +
    filters.priorities.length +
    filters.tags.length +
    (filters.datePreset ? 1 : 0)
  );
}
