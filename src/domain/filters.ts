import { addDays, dateKeyOf, formatISODate, parseLocalDate } from '@/lib/date';
import type { Filters } from '@/store/useUiStore';
import type { Item, Priority } from '@/types';
import { expandOccurrences } from './recurrence';

export type DatePreset = 'overdue' | 'today' | 'week' | 'nodate';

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
