import type { ItemPatch } from '@/db/repository';
import type { Item, OccurrenceState, RecurrenceRule } from '@/types';
import { resolveOccurrenceStatus } from './recurrence';
import { habitStreak } from './stats';

export function completeOccurrencePatch(item: Item, occKey: string, ts: number = Date.now()) {
  if (!isOccKey(occKey)) return null;
  const resolved = resolveOccurrenceStatus(item, occKey).status;
  if (resolved === 'done' || resolved === 'cancelled') return null;
  return donePatch(item, occKey, ts);
}

function donePatch(item: Item, occKey: string, ts: number): ItemPatch | null {
  const occurrences = occurrenceStateForPatch(item, occKey, ts);
  const rule = withoutOverrideStatus(item, occKey);
  const patch: ItemPatch = {};
  if (occurrences) patch.occurrences = occurrences;
  if (rule !== item.recurrence) patch.recurrence = rule;
  if (item.kind === 'bill') {
    const payments = { ...item.data.payments };
    const expected =
      Number.isFinite(item.data.amount) && item.data.amount > 0 ? item.data.amount : undefined;
    const next = payments[occKey] ?? (expected ? { paidAt: ts, amount: expected } : undefined);
    if (next) payments[occKey] = next;
    if (payments[occKey] !== item.data.payments[occKey]) patch.data = { ...item.data, payments };
    if (!item.recurrence) {
      const completedAt = patch.occurrences?.[occKey]?.completedAt ?? item.completedAt ?? ts;
      if (item.status !== 'done') patch.status = 'done';
      if (item.completedAt !== completedAt) patch.completedAt = completedAt;
    }
  } else if (item.kind === 'habit') {
    const cand = {
      ...item,
      occurrences: patch.occurrences ?? item.occurrences,
      ...(rule !== item.recurrence ? { recurrence: rule } : {}),
    };
    const streak = habitStreak(cand);
    const cur = item.data.streak;
    const same =
      cur &&
      cur.current === streak.current &&
      cur.best === streak.best &&
      cur.lastAt === streak.lastAt;
    if (!same) patch.data = { ...item.data, streak };
  }
  return Object.keys(patch).length ? patch : null;
}

function occurrenceStateForPatch(item: Item, occKey: string, ts: number) {
  const existing = item.occurrences[occKey];
  const completedAt = existing?.completedAt ?? ts;
  const resolved = resolveOccurrenceStatus(item, occKey).status;
  if (resolved === 'done' && existing?.completedAt === completedAt) return null;
  return {
    ...item.occurrences,
    [occKey]: { ...existing, status: 'done', completedAt } as OccurrenceState,
  };
}

/** Rule with a legacy override status erased (`item.occurrences` stays authoritative). */
function withoutOverrideStatus(item: Item, occKey: string): RecurrenceRule | null {
  const rule = item.recurrence;
  const override = rule?.overrides[occKey];
  if (!rule || !override?.status) return rule;
  const rest = { ...override };
  delete rest.status;
  const overrides = { ...rule.overrides };
  if (Object.keys(rest).length === 0) delete overrides[occKey];
  else overrides[occKey] = rest;
  return { ...rule, overrides };
}

/** True for a real local `YYYY-MM-DD` day (Date rollover rejected). */
export function isOccKey(value: string | undefined): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const p = new Date(y, m - 1, d);
  return p.getFullYear() === y && p.getMonth() === m - 1 && p.getDate() === d;
}
