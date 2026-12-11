import { itemRepo, type ItemPatch } from '@/db/repository';
import { newId } from '@/lib/id';
import {
  calendarDaysBetween,
  dateKeyOf,
  formatISODate,
  formatISODateTime,
  parseLocalDate,
  addDays as addDaysToDate,
  startOfDay,
  endOfDay,
} from '@/lib/date';
import { useUiStore, UNDO_TOAST_DURATION_MS } from '@/store/useUiStore';
import { notifyQuotaExceeded } from '@/lib/quota';
import {
  expandOccurrences,
  hasOccurrenceOnOrAfter,
  occurrenceCount,
  resolveOccurrenceStatus,
  splitSeries,
} from './recurrence';
import { createItem } from './itemFactory';
import type { ItemDragData } from '@/features/shell/dnd';
import { completeOccurrencePatch } from './completeOccurrence';
import type { ShoppingLineDraft } from './quickadd';
import { pruneExpiredAbsolute } from './reminders';
import { habitStreak } from './stats';
import {
  MAX_HISTORY,
  type HistoryEntry,
  type Item,
  type ItemStatus,
  type OccurrenceState,
  type Priority,
  type RecurrenceRule,
} from '@/types';

function pushUndo(label: string, run: () => Promise<void> | void): string {
  return useUiStore.getState().pushUndo({ label, run });
}

function toast(message: string, tone: 'info' | 'success' | 'error' = 'info') {
  useUiStore.getState().pushToast({ message, tone });
}

/**
 * Run a persisted write: a quota failure raises the storage-full toast and
 * rethrows, so no undo entry or success toast follows a failed write and
 * callers that catch (QuickAdd, the editor) keep their own failure path.
 * Non-quota errors rethrow untouched with no toast, as before.
 */
async function guardedWrite<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    notifyQuotaExceeded(error);
    throw error;
  }
}

/**
 * Show an undoable toast scoped to the entry its own action pushed. `undoId` pins the
 * action to that entry, so an older toast cannot revert a newer unrelated action; if the
 * entry is gone (evicted by the stack cap or already undone) the action is a safe no-op.
 */
function toastWithUndo(message: string, undoId: string) {
  useUiStore.getState().pushToast({
    message,
    tone: 'info',
    duration: UNDO_TOAST_DURATION_MS,
    actionLabel: 'Undo',
    onAction: async () => {
      const did = await useUiStore.getState().undo(undoId);
      if (!did) useUiStore.getState().pushToast({ message: 'Undo expired', tone: 'info' });
    },
  });
}

/** `itemRepo.updateAtomic` under `guardedWrite`, for the patch paths below. */
function updateAtomicGuarded(
  id: string,
  build: (existing: Item) => ItemPatch | null,
): Promise<{ before: Item; after: Item } | undefined> {
  return guardedWrite(() => itemRepo.updateAtomic(id, build));
}

function buildHistory(existing: Item, patch: ItemPatch): HistoryEntry[] {
  const timestamp = Date.now();
  const entries: HistoryEntry[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'history' || key === 'occurrences' || key === 'updatedAt' || value === undefined) {
      continue;
    }
    const oldValue = (existing as unknown as Record<string, unknown>)[key];
    const oldString =
      typeof oldValue === 'object' ? JSON.stringify(oldValue) : String(oldValue ?? '');
    const newString = typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
    if (oldString === newString) continue;
    entries.push({
      id: newId(),
      timestamp,
      field: key.charAt(0).toUpperCase() + key.slice(1).replace(/([A-Z])/g, ' $1'),
      oldValue: oldString,
      newValue: newString,
      user: 'User',
    });
  }
  return entries;
}

/** Append history entries, keeping only the newest `MAX_HISTORY`. */
function appendHistory(existing: Item, patch: ItemPatch): HistoryEntry[] {
  return [...existing.history, ...buildHistory(existing, patch)].slice(-MAX_HISTORY);
}

export async function createItemPersisted(item: Item): Promise<Item> {
  await guardedWrite(() => itemRepo.create(item));
  pushUndo(`Create “${item.title}”`, async () => {
    await itemRepo.remove(item.id);
  });
  return item;
}

export async function createItemsPersisted(items: Item[], label?: string): Promise<void> {
  if (!items.length) return;
  await guardedWrite(() => itemRepo.createMany(items));
  pushUndo(label ?? `Create ${items.length} items`, async () => {
    await itemRepo.removeMany(items.map((i) => i.id));
  });
}

/**
 * Add shopping lines as ONE undo (#160): group dup lines by normalized
 * title+unit, merge against existing rows, push one undo covering fresh
 * rows plus merged-row snapshots. Caller validates first.
 */
export async function addShoppingBatch(
  drafts: ShoppingLineDraft[],
  listId: string | null,
): Promise<{ added: number; merged: number }> {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const groups = new Map<string, Required<ShoppingLineDraft>>();
  for (const draft of drafts) {
    const qty = Number.isFinite(draft.quantity) && draft.quantity > 0 ? draft.quantity : 1;
    const key = `${norm(draft.title)}|${norm(draft.unit ?? '')}`;
    const group = groups.get(key) ?? {
      title: draft.title,
      quantity: 0,
      unit: draft.unit ?? '',
      tags: [],
    };
    group.quantity += qty;
    for (const tag of draft.tags ?? []) if (!group.tags.includes(tag)) group.tags.push(tag);
    groups.set(key, group);
  }
  const existing = await itemRepo.byKind('shopping');
  const fresh: Item[] = [];
  const befores: Item[] = [];
  const patches: Array<{ id: string; patch: ItemPatch }> = [];
  for (const group of groups.values()) {
    const match = existing.find(
      (c) =>
        c.kind === 'shopping' &&
        !c.archivedAt &&
        c.listId === listId &&
        norm(c.title) === norm(group.title) &&
        norm(c.data.unit ?? '') === norm(group.unit),
    );
    if (match && match.kind === 'shopping') {
      const baseQty = Number.isFinite(match.data.quantity) ? match.data.quantity : 1;
      const data = { ...match.data, quantity: baseQty + group.quantity, purchased: false };
      befores.push(match);
      patches.push({ id: match.id, patch: { data, history: appendHistory(match, { data }) } });
    } else {
      fresh.push(
        createItem({
          kind: 'shopping',
          title: group.title,
          listId,
          tags: group.tags,
          data: {
            quantity: group.quantity,
            ...(group.unit ? { unit: group.unit } : {}),
            purchased: false,
          },
        }),
      );
    }
  }
  if (patches.length) await guardedWrite(() => itemRepo.updateMany(patches));
  if (fresh.length) await guardedWrite(() => itemRepo.createMany(fresh));
  if (patches.length || fresh.length) {
    pushUndo(`Add ${groups.size} shopping items`, async () => {
      if (fresh.length) await itemRepo.removeMany(fresh.map((i) => i.id));
      if (befores.length) await itemRepo.createMany(befores);
    });
  }
  return { added: fresh.length, merged: patches.length };
}

/**
 * Duplicate an item as a fresh starting point (#183): new ids, status `todo`, and
 * completion state/history cleared, while kind data, checklist, tags, schedule,
 * recurrence, reminders and list are kept (shopping starts unpurchased, notes keep
 * their pin). Subtasks are copied recursively under the clone unless excluded.
 * The stored row is the source, so an unsaved editor draft is never copied; the
 * whole copy is one undoable action.
 */
export async function cloneItem(
  item: Item,
  options?: { includeDescendants?: boolean },
): Promise<Item> {
  const stored = (await itemRepo.get(item.id)) ?? item;
  const descendants =
    options?.includeDescendants === false ? [] : await itemRepo.collectDescendants(item.id);
  const now = Date.now();
  const idMap = new Map<string, string>();
  const build = (source: Item): Item => {
    const clone = structuredClone(source);
    const id = newId();
    idMap.set(source.id, id);
    clone.id = id;
    clone.status = 'todo';
    clone.completedAt = null;
    clone.archivedAt = null;
    clone.occurrences = {};
    clone.history = [];
    clone.createdAt = now;
    clone.updatedAt = now;
    if (clone.kind === 'shopping') clone.data.purchased = false;
    return clone;
  };
  const clone = build(stored);
  const copies = descendants.map(build);
  for (const copy of copies) {
    if (copy.parentId && idMap.has(copy.parentId)) copy.parentId = idMap.get(copy.parentId)!;
  }
  const all = [clone, ...copies];
  await guardedWrite(() => itemRepo.createMany(all));
  const undoId = pushUndo(`Duplicate “${stored.title}”`, async () => {
    await itemRepo.removeMany(all.map((i) => i.id));
  });
  toastWithUndo(`Duplicated “${stored.title}”`, undoId);
  return clone;
}

/**
 * Add a shopping item, merging into an existing row when the conservative match holds:
 * same list, normalized title (trim/collapse space/lowercase) and same unit
 * (case-insensitive). Archived rows never match; a purchased match is unpurchased
 * (add-again). Unit mismatch stays a separate row — no silent conversion.
 */
export async function addShoppingItem(item: Item): Promise<{ item: Item; merged: boolean }> {
  if (item.kind !== 'shopping') {
    await createItemPersisted(item);
    return { item, merged: false };
  }
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const unit = norm(item.data.unit ?? '');
  const key = norm(item.title);
  const candidates = await itemRepo.byKind('shopping');
  const match = candidates.find(
    (c) =>
      c.kind === 'shopping' &&
      !c.archivedAt &&
      c.listId === item.listId &&
      norm(c.title) === key &&
      norm(c.data.unit ?? '') === unit,
  );
  if (!match) {
    await createItemPersisted(item);
    return { item, merged: false };
  }
  const addQty =
    Number.isFinite(item.data.quantity) && item.data.quantity > 0 ? item.data.quantity : 1;
  const result = await updateAtomicGuarded(match.id, (stored) => {
    if (stored.kind !== 'shopping' || stored.archivedAt) return null;
    if (
      norm(stored.title) !== key ||
      norm(stored.data.unit ?? '') !== unit ||
      stored.listId !== item.listId
    ) {
      return null;
    }
    const baseQty = Number.isFinite(stored.data.quantity) ? stored.data.quantity : 1;
    const data = { ...stored.data, quantity: baseQty + addQty, purchased: false };
    return { data, history: appendHistory(stored, { data }) };
  });
  if (!result) {
    await createItemPersisted(item);
    return { item, merged: false };
  }
  const undoId = pushUndo(`Merge “${result.before.title}”`, async () => {
    await itemRepo.create(result.before);
  });
  toastWithUndo(`Added ${addQty} more “${result.after.title}”`, undoId);
  return { item: result.after, merged: true };
}

/** Persist an edited item, recording a history entry for each changed field. */
export async function saveItem(item: Item, options?: { silent?: boolean }): Promise<Item> {
  const existing = await itemRepo.get(item.id);
  const patch: ItemPatch = { ...item, updatedAt: Date.now() };
  if (existing) {
    // The history and the undo snapshot are derived from the row the transaction reads, so a
    // concurrent edit cannot make this save append history or restore a stale snapshot.
    const result = await updateAtomicGuarded(item.id, (stored) => ({
      ...patch,
      history: appendHistory(stored, patch),
    }));
    if (result) {
      pushUndo(`Edit “${item.title}”`, async () => {
        await itemRepo.create(result.before);
      });
    }
  } else {
    const descendants = await itemRepo.collectDescendants(item.id);
    await guardedWrite(() =>
      itemRepo.create({
        ...item,
        history: Array.isArray(item.history) ? item.history.slice(-MAX_HISTORY) : [],
        updatedAt: Date.now(),
      }),
    );
    pushUndo(`Create “${item.title}”`, async () => {
      await itemRepo.removeMany([item.id, ...descendants.map((child) => child.id)]);
    });
  }
  if (!options?.silent) toast('Saved', 'success');
  return item;
}

export async function patchItem(
  id: string,
  patch: ItemPatch,
  options?: {
    silent?: boolean;
    undoLabel?: string;
    undoToast?: string;
    trackHistory?: boolean;
    trackUndo?: boolean;
  },
): Promise<Item | undefined> {
  // The read, the history append, the merge and the write run in one transaction, so a concurrent
  // write to the same row cannot be dropped or leave this patch's history based on a stale row.
  const result = await updateAtomicGuarded(id, (existing) => {
    const next: ItemPatch = { ...patch };
    if (options?.trackHistory !== false) {
      next.history = appendHistory(existing, patch);
    } else {
      next.history = existing.history.slice(-MAX_HISTORY);
    }
    return next;
  });
  if (!result) return undefined;
  let undoId: string | undefined;
  if (options?.trackUndo !== false) {
    undoId = pushUndo(options?.undoLabel ?? `Change “${result.before.title}”`, async () => {
      await itemRepo.create(result.before);
    });
  }
  if (options?.undoToast && undoId) toastWithUndo(options.undoToast, undoId);
  else if (!options?.silent) toast('Updated', 'success');
  return result.after;
}

async function patchItemAtomic(
  id: string,
  build: (existing: Item) => ItemPatch | null,
  options?: { silent?: boolean; undoLabel?: string; undoToast?: string },
): Promise<Item | undefined> {
  const result = await updateAtomicGuarded(id, (existing) => {
    const patch = build(existing);
    if (!patch) return null;
    return { ...patch, history: patch.history ?? appendHistory(existing, patch) };
  });
  if (!result) return undefined;
  const undoId = pushUndo(options?.undoLabel ?? `Change “${result.before.title}”`, async () => {
    await itemRepo.create(result.before);
  });
  if (options?.undoToast) toastWithUndo(options.undoToast, undoId);
  else if (!options?.silent) toast('Updated', 'success');
  return result.after;
}

export async function deleteItem(item: Item): Promise<void> {
  const descendants = await itemRepo.collectDescendants(item.id);
  await guardedWrite(() => itemRepo.removeWithChildren(item.id));
  const undoId = pushUndo(`Delete “${item.title}”`, async () => {
    await itemRepo.createMany([item, ...descendants]);
  });
  toastWithUndo('Deleted', undoId);
}

export async function deleteItems(items: Item[]): Promise<void> {
  if (!items.length) return;
  const deleted = [...items];
  const ids = new Set(items.map((i) => i.id));
  for (const item of items) {
    for (const descendant of await itemRepo.collectDescendants(item.id)) {
      if (ids.has(descendant.id)) continue;
      ids.add(descendant.id);
      deleted.push(descendant);
    }
  }
  await guardedWrite(() => itemRepo.removeMany([...ids]));
  // `deleted` is the selection plus every newly-collected descendant, so its length is the
  // honest number of rows removed — not just the top-level selection the caller passed.
  const undoId = pushUndo(`Delete ${deleted.length} items`, async () => {
    await itemRepo.createMany(deleted);
  });
  toastWithUndo(`Deleted ${deleted.length} items`, undoId);
}

export async function archiveItem(item: Item): Promise<void> {
  await patchItem(
    item.id,
    { archivedAt: Date.now() },
    {
      silent: true,
      trackHistory: false,
      undoToast: `Archived “${item.title || 'Untitled'}”`,
    },
  );
}

export async function restoreItem(item: Item): Promise<void> {
  await patchItem(item.id, { archivedAt: null }, { silent: true, trackHistory: false });
  toast('Restored', 'success');
}

/**
 * Record the actual amount paid for one bill occurrence (omitted `amount` clears it).
 * Partial/above amounts persist; ≤0/NaN writes nothing. Returns whether a row was written.
 * The payment and the occurrence's done state move together in the same patch (and the
 * series status too for a non-recurring bill), so Bills and the calendar cards agree;
 * history stays silent exactly as payment writes always have.
 */
export async function recordBillPayment(
  item: Item,
  occKey: string,
  amount?: number,
): Promise<boolean> {
  if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) return false;
  const result = await patchItemAtomic(
    item.id,
    (stored) => {
      if (stored.kind !== 'bill') return null;
      if (
        amount === undefined &&
        !stored.data.payments[occKey] &&
        resolveOccurrenceStatus(stored, occKey).status !== 'done'
      ) {
        return null;
      }
      const patch = billPaidPatch(
        stored,
        occKey,
        amount === undefined ? 'todo' : 'done',
        Date.now(),
        amount,
      );
      if (!patch) return null;
      return { ...patch, history: stored.history.slice(-MAX_HISTORY) };
    },
    { silent: true },
  );
  return result !== undefined;
}

/** Toggle an occurrence paid at the series amount, or clear its recorded payment. */
export async function toggleBillPaid(item: Item, occKey: string): Promise<void> {
  if (item.kind !== 'bill') return;
  await recordBillPayment(
    item,
    occKey,
    item.data.payments?.[occKey] ? undefined : item.data.amount,
  );
}

/**
 * Apply one patch shape to many items under a single undo entry and one undo toast, so a
 * bulk action is one reversible step (one Ctrl+Z restores every row) instead of N entries
 * that evict each other from the capped undo stack. Each row is still written through
 * `updateAtomic`, so history/streak derivations read the stored row. Rows the builder
 * returns `null` for (already matching) are skipped; if none change, nothing is pushed.
 */
async function patchItemsGrouped(
  items: Item[],
  build: (existing: Item) => ItemPatch | null,
  options: {
    label: (count: number) => string;
    toast: (count: number) => string;
    trackHistory?: boolean;
  },
): Promise<void> {
  const unique = [...new Map(items.map((i) => [i.id, i])).values()];
  const befores: Item[] = [];
  for (const item of unique) {
    const result = await updateAtomicGuarded(item.id, (existing) => {
      const patch = build(existing);
      if (!patch) return null;
      const history =
        options.trackHistory === false
          ? existing.history.slice(-MAX_HISTORY)
          : appendHistory(existing, patch);
      return { ...patch, history };
    });
    if (result) befores.push(result.before);
  }
  if (!befores.length) return;
  const undoId = pushUndo(options.label(befores.length), async () => {
    await itemRepo.createMany(befores);
  });
  toastWithUndo(options.toast(befores.length), undoId);
}

export async function completeItems(items: Item[]): Promise<void> {
  const timestamp = Date.now();
  await patchItemsGrouped(
    items,
    (existing) => {
      const completedAt = existing.completedAt ?? timestamp;
      if (existing.status === 'done' && existing.completedAt === completedAt) return null;
      const patch: ItemPatch = { status: 'done', completedAt };
      const derived = streakPatch({ ...existing, status: 'done', completedAt });
      if (derived) Object.assign(patch, derived);
      return patch;
    },
    { label: (n) => `Complete ${n} items`, toast: (n) => `Completed ${n} items` },
  );
}

export async function archiveItems(items: Item[]): Promise<void> {
  const timestamp = Date.now();
  await patchItemsGrouped(items, (e) => (e.archivedAt ? null : { archivedAt: timestamp }), {
    label: (n) => `Archive ${n} items`,
    toast: (n) => `Archived ${n} items`,
    trackHistory: false,
  });
}

export async function restoreItems(items: Item[]): Promise<void> {
  await patchItemsGrouped(items, (e) => (e.archivedAt ? { archivedAt: null } : null), {
    label: (n) => `Restore ${n} items`,
    toast: (n) => `Restored ${n} items`,
    trackHistory: false,
  });
}

export async function moveItems(items: Item[], listId: string | null): Promise<void> {
  await patchItemsGrouped(items, (e) => (e.listId === listId ? null : { listId }), {
    label: (n) => `Move ${n} items`,
    toast: (n) => `Moved ${n} items`,
    trackHistory: false,
  });
}

/** The occurrence state a status write produces, or `null` when nothing changes. */
function occurrenceStateFor(
  item: Item,
  occKey: string,
  status: ItemStatus,
  timestamp: number,
): Record<string, OccurrenceState> | null {
  const existing = item.occurrences[occKey];
  // A legacy override status is the only thing that can make a status write a no-op while the
  // occurrence still has no state, so compare against the resolved status, not the stored one.
  const resolved = resolveOccurrenceStatus(item, occKey).status;
  const completedAt = status === 'done' ? (existing?.completedAt ?? timestamp) : null;
  if (resolved === status && existing && existing.completedAt === completedAt) return null;
  return {
    ...item.occurrences,
    [occKey]: { ...existing, status, completedAt } as OccurrenceState,
  };
}

/**
 * The derived `data.streak` for a habit after a status write, or `null` when it is
 * unchanged. `item` is the candidate state the same write is about to persist, so the
 * streak is computed from the post-write occurrences rather than a separate re-read.
 */
function streakPatch(item: Item): ItemPatch | null {
  if (item.kind !== 'habit') return null;
  const streak = habitStreak(item);
  const current = item.data.streak;
  if (
    current &&
    current.current === streak.current &&
    current.best === streak.best &&
    current.lastAt === streak.lastAt
  ) {
    return null;
  }
  return { data: { ...item.data, streak } };
}

/** Rule with a legacy override status erased, so `item.occurrences` stays authoritative. */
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

/**
 * One patch keeping a bill's paid state singular: `done` records a payment for `occKey`
 * (the explicit `amount` when given, else the already-recorded payment, else the full
 * expected amount) and any other status clears it, alongside the occurrence state (and
 * the series status for a non-recurring bill). `null` when already in sync, so callers
 * write the row — and push their single undo entry — exactly once.
 */
function billPaidPatch(
  stored: Item,
  occKey: string,
  status: ItemStatus,
  timestamp: number,
  amount?: number,
): ItemPatch | null {
  if (stored.kind !== 'bill') return null;
  const payments = { ...stored.data.payments };
  let paymentChanged = false;
  if (status === 'done') {
    const expected =
      Number.isFinite(stored.data.amount) && stored.data.amount > 0
        ? stored.data.amount
        : undefined;
    const next =
      amount !== undefined
        ? { paidAt: timestamp, amount }
        : (payments[occKey] ?? (expected ? { paidAt: timestamp, amount: expected } : undefined));
    if (
      next &&
      (next.amount !== payments[occKey]?.amount || next.paidAt !== payments[occKey]?.paidAt)
    ) {
      payments[occKey] = next;
      paymentChanged = true;
    }
  } else if (payments[occKey]) {
    delete payments[occKey];
    paymentChanged = true;
  }
  const occurrences = occurrenceStateFor(stored, occKey, status, timestamp);
  const rule = withoutOverrideStatus(stored, occKey);
  const patch: ItemPatch = {};
  if (paymentChanged) patch.data = { ...stored.data, payments };
  if (occurrences) patch.occurrences = occurrences;
  if (rule !== stored.recurrence) patch.recurrence = rule;
  if (!stored.recurrence) {
    const completedAt =
      status === 'done'
        ? (occurrences?.[occKey]?.completedAt ??
          stored.occurrences[occKey]?.completedAt ??
          stored.completedAt ??
          timestamp)
        : null;
    if (stored.status !== status) patch.status = status;
    if (stored.completedAt !== completedAt) patch.completedAt = completedAt;
  }
  return Object.keys(patch).length ? patch : null;
}

export async function setStatus(
  item: Item,
  status: ItemStatus,
  occKey?: string | null,
): Promise<void> {
  const timestamp = Date.now();
  const undoToast =
    status === 'done'
      ? `Completed “${item.title || 'Untitled'}”`
      : status === 'todo'
        ? `Reopened “${item.title || 'Untitled'}”`
        : undefined;
  if (occKey) {
    // One occurrence's status lives in `item.occurrences` — the map `toggleDone` writes — so
    // the card checkbox, `resolveOccurrenceStatus` and the stored state always agree. A habit's
    // derived streak is computed from that same candidate state inside the one transaction, so
    // concurrent toggles cannot persist a streak derived from a stale snapshot.
    await patchItemAtomic(
      item.id,
      (stored) => {
        if (stored.kind === 'bill') {
          // Checking a bill card pays it (full expected amount) in the same patch, unchecking
          // clears both — one write, one undo entry, and no history entry for the payment
          // itself (payments have always been history-silent).
          const paid = billPaidPatch(stored, occKey, status, timestamp);
          if (!paid) return null;
          return { ...paid, history: appendHistory(stored, { ...paid, data: undefined }) };
        }
        const occurrences = occurrenceStateFor(stored, occKey, status, timestamp);
        const rule = withoutOverrideStatus(stored, occKey);
        const changed = occurrences !== null || rule !== stored.recurrence;
        if (!changed) return null;
        const patch: ItemPatch = {};
        if (occurrences) patch.occurrences = occurrences;
        if (rule !== stored.recurrence) patch.recurrence = rule;
        const derived = streakPatch({ ...stored, occurrences: occurrences ?? stored.occurrences });
        if (derived) Object.assign(patch, derived);
        return patch;
      },
      { silent: true, undoToast },
    );
    return;
  }
  await patchItemAtomic(
    item.id,
    (stored) => {
      if (stored.kind === 'bill' && !stored.recurrence) {
        // A series-level toggle (Matrix card) has no occKey; its sole occurrence is the
        // bill's own date, the same key BillsView expands. A recurring series keeps the
        // plain status write below — there is no single occurrence to pay.
        const key = dateKeyOf(stored.start ?? stored.dueAt);
        if (key) {
          const paid = billPaidPatch(stored, key, status, timestamp);
          if (!paid) return null;
          return { ...paid, history: appendHistory(stored, { ...paid, data: undefined }) };
        }
      }
      const completedAt = status === 'done' ? (stored.completedAt ?? timestamp) : null;
      if (stored.status === status && stored.completedAt === completedAt) return null;
      const patch: ItemPatch = { status, completedAt };
      const derived = streakPatch({ ...stored, status, completedAt });
      if (derived) Object.assign(patch, derived);
      return patch;
    },
    { silent: true, undoToast },
  );
}

export async function toggleDone(item: Item, occKey?: string | null): Promise<void> {
  const isDone = occKey
    ? resolveOccurrenceStatus(item, occKey).status === 'done'
    : item.status === 'done';
  const nextStatus: ItemStatus = isDone ? 'todo' : 'done';
  await setStatus(item, nextStatus, occKey);
}

export async function markDone(item: Item, occKey?: string | null) {
  if (!occKey) {
    if (item.status === 'done' || item.status === 'cancelled') return false;
    await setStatus(item, 'done', null);
    return true;
  }
  const key = occKey;
  const result = await patchItemAtomic(
    item.id,
    (stored) => {
      const patch = completeOccurrencePatch(stored, key);
      if (!patch) return null;
      return stored.kind === 'bill' ? { ...patch, data: undefined } : patch;
    },
    { silent: true, undoToast: `Completed “${item.title || 'Untitled'}”` },
  );
  return result !== undefined;
}

/**
 * Toggle a habit's occurrence for today. Shared by the Habits and Today views so the
 * entry points cannot drift: today's first expanded occurrence. When the habit is not
 * scheduled today there is no occurrence to toggle, so this writes nothing rather than
 * recording invisible state under today's key that expansion can never read back.
 * The persisted row is authoritative, so a stale caller snapshot cannot toggle a day
 * the stored series does not expand.
 */
export async function toggleHabitOccurrence(habit: Item): Promise<void> {
  const stored = (await itemRepo.get(habit.id)) ?? habit;
  const occ = expandOccurrences(stored, startOfDay(new Date()), endOfDay(new Date()))[0];
  if (!occ) return;
  await toggleHabitCount(stored, occ.occKey);
}

/**
 * Count-habit tap (#70 Option A): +1 up to target, tap at target resets to 0.
 * 1x habits toggle as before. One atomic write = one undo entry per tap.
 */
async function toggleHabitCount(stored: Item, occKey: string): Promise<void> {
  const target = stored.kind === 'habit' ? Math.max(1, Number(stored.data?.target?.count) || 1) : 0;
  if (target <= 1 || stored.kind !== 'habit') {
    await toggleDone(stored, occKey);
    return;
  }
  if (stored.occurrences[occKey]?.status === 'cancelled') return;
  const hint = occurrenceCount(stored, occKey);
  const timestamp = Date.now();
  const title = stored.title || 'Untitled habit';
  await patchItemAtomic(
    stored.id,
    (fresh) => {
      if (fresh.kind !== 'habit') return null;
      const cur = occurrenceCount(fresh, occKey);
      const value = cur >= target ? 0 : Math.min(target, cur + 1);
      const prev = fresh.occurrences[occKey];
      const done = value >= target;
      const state: OccurrenceState = {
        ...prev,
        status: done ? 'done' : value > 0 ? 'doing' : 'todo',
        completedAt: done ? (prev?.completedAt ?? timestamp) : null,
        count: value,
      };
      const occurrences = { ...fresh.occurrences, [occKey]: state };
      const rule = withoutOverrideStatus(fresh, occKey);
      const patch: ItemPatch = { occurrences };
      if (rule !== fresh.recurrence) patch.recurrence = rule;
      const derived = streakPatch({ ...fresh, occurrences });
      if (derived) Object.assign(patch, derived);
      return patch;
    },
    {
      silent: true,
      undoToast:
        hint >= target
          ? `Completed “${title}”`
          : hint === 0 && stored.occurrences[occKey]
            ? `Reset “${title}”`
            : `Logged ${hint + 1}/${target} “${title}”`,
    },
  );
}

/**
 * Toggle a habit occurrence on `occKey` for recent backfill only: the key must be a
 * scheduled occurrence within the last 7 days (today included). Future, non-scheduled
 * and older keys write nothing, preserving #120. The stored row is authoritative.
 * Count habits increment that day exactly like today's tap (same guards).
 */
export async function toggleHabitOccurrenceOn(habit: Item, occKey: string): Promise<void> {
  const stored = (await itemRepo.get(habit.id)) ?? habit;
  const day = parseLocalDate(occKey);
  if (!day) return;
  const diff = calendarDaysBetween(day, new Date());
  if (diff < 0 || diff > 7) return;
  const occ = expandOccurrences(stored, startOfDay(day), endOfDay(day)).find(
    (o) => o.occKey === occKey,
  );
  if (!occ) return;
  await toggleHabitCount(stored, occ.occKey);
}

export async function setPriority(
  item: Item,
  urgency: Priority,
  importance: Priority,
): Promise<void> {
  await patchItem(item.id, { urgency, importance }, { silent: true });
}

// Shift a local date(-time) by whole calendar days, preserving time-of-day/shape; null if empty.
function shiftValueDays(value: string | null | undefined, days: number): string | null {
  if (!value || days === 0) return value ?? null;
  const parsed = parseLocalDate(value);
  if (!parsed) return value;
  const shifted = addDaysToDate(parsed, days);
  return value.includes('T') ? formatISODateTime(shifted) : formatISODate(shifted);
}

// Reschedule a dragged occurrence onto `dateKey`, preserving duration/time (#114): a recurring
// item moves only this occurrence via an override (series anchor untouched); a plain item patches
// start/end/dueAt. Same-day (or bad/dateless) drops write nothing. Resolves to whether a row was written.
export async function rescheduleToDay(drag: ItemDragData, dateKey: string): Promise<boolean> {
  const dest = parseLocalDate(dateKey);
  if (!dest) return false;
  const stored = (await itemRepo.get(drag.item.id)) ?? drag.item; // stored row is authoritative
  const srcStart = drag.occStart ?? stored.start;
  const srcDate = srcStart ? parseLocalDate(srcStart) : null;
  if (!srcDate) return false;
  const days = calendarDaysBetween(srcDate, dest);
  if (days === 0) return false;
  const nextStart = shiftValueDays(srcStart, days);
  const nextEnd = shiftValueDays(drag.occEnd !== undefined ? drag.occEnd : stored.end, days);
  if (stored.recurrence) {
    const key = drag.occurrenceKey ?? dateKeyOf(stored.start) ?? dateKeyOf(srcStart);
    if (!key) return false;
    await updateOccurrence(stored, key, { start: nextStart!, end: nextEnd ?? undefined });
    return true;
  }
  const patch: ItemPatch = { start: nextStart, allDay: drag.occAllDay ?? stored.allDay };
  if (stored.dueAt && dateKeyOf(stored.dueAt) === dateKeyOf(stored.start))
    patch.dueAt = shiftValueDays(stored.dueAt, days);
  if (nextEnd !== undefined) patch.end = nextEnd;
  const result = await patchItemAtomic(stored.id, (fresh) => (fresh.recurrence ? null : patch), {
    silent: true,
  });
  return result !== undefined;
}

// Move an item to another list (#114 Part B; 'inbox' is the virtual no-list bucket → null).
// Same-target drops write nothing. Used by the AppShell `list:` drop case.
export async function moveItemToList(item: Item, listId: string): Promise<boolean> {
  const target = listId === 'inbox' ? null : listId;
  const stored = (await itemRepo.get(item.id)) ?? item;
  if (stored.listId === target) return false;
  await patchItem(stored.id, { listId: target }, { silent: true });
  return true;
}

// Quick-log numeric goal progress: atomic read-modify-write, silent, history-free.
// The one toast fires only on the write that crosses the target (#178), decided from the
// stored row inside the transaction so parallel increments cannot double-fire it.
async function patchNumericGoal(id: string, next: (current: number) => number) {
  let crossedTitle: string | null = null;
  const result = await patchItemAtomic(
    id,
    (stored) => {
      if (stored.kind !== 'goal' || stored.data.metric.type !== 'numeric') return null;
      const current = stored.data.metric.current ?? 0;
      const value = next(current);
      if (value === current) return null;
      const target = stored.data.metric.target ?? 1;
      if (target > 0 && current < target && value >= target) {
        crossedTitle = stored.title || 'Untitled goal';
      }
      const metric = { ...stored.data.metric, current: value };
      return { data: { ...stored.data, metric }, history: stored.history.slice(-MAX_HISTORY) };
    },
    { silent: true },
  );
  if (result && crossedTitle) toast(`Completed “${crossedTitle}”`, 'success');
  return result;
}

export async function setNumericGoalCurrent(id: string, current: number) {
  return Number.isFinite(current) ? patchNumericGoal(id, () => Math.max(0, current)) : undefined;
}

export async function adjustNumericGoalCurrent(id: string, delta: number) {
  return Number.isFinite(delta) ? patchNumericGoal(id, (c) => Math.max(0, c + delta)) : undefined;
}

/** Adjust shopping quantity from the stored row (atomic, clamped ≥0), so rapid taps compose. */
export async function adjustShoppingQuantity(id: string, delta: number) {
  if (!Number.isFinite(delta) || delta === 0) return undefined;
  return patchItemAtomic(
    id,
    (stored) => {
      if (stored.kind !== 'shopping') return null;
      const current = Number.isFinite(stored.data.quantity) ? stored.data.quantity : 1;
      const quantity = Math.max(0, current + delta);
      if (quantity === current) return null;
      return { data: { ...stored.data, quantity }, history: stored.history.slice(-MAX_HISTORY) };
    },
    { silent: true },
  );
}

export async function updateOccurrence(
  item: Item,
  occKey: string,
  patch: { start?: string; end?: string | null; notes?: string },
): Promise<void> {
  const rule = item.recurrence;
  if (!rule) {
    // A non-recurring item has no override map, so every supported field the caller
    // provides is a plain column write. `undefined` means "leave unchanged"; `end: null`
    // clears it.
    const next: ItemPatch = {};
    if (patch.start !== undefined) next.start = patch.start;
    if (patch.end !== undefined) next.end = patch.end;
    if (patch.notes !== undefined) next.notes = patch.notes;
    await patchItem(item.id, next);
    return;
  }
  const overrides = {
    ...rule.overrides,
    [occKey]: { ...(rule.overrides[occKey] ?? {}), ...patch },
  };
  await patchItem(item.id, { recurrence: { ...rule, overrides } }, { silent: true });
}

/** Add `occKey` to the series exceptions so it no longer expands; the series row stays. */
export async function skipOccurrence(item: Item, occKey: string): Promise<void> {
  // The exceptions list is read and rewritten inside the transaction, so two skips of different
  // occurrences serialize instead of each writing a list built from the same stale snapshot.
  // The persisted row is the base: the editor hands over a draft that can carry an unsaved
  // series-wide rule, and skipping one occurrence must not write that rule.
  const result = await patchItemAtomic(
    item.id,
    (stored) => {
      const rule = stored.recurrence;
      if (!rule || rule.exceptions.includes(occKey)) return null;
      return { recurrence: { ...rule, exceptions: [...rule.exceptions, occKey] } };
    },
    { silent: true },
  );
  if (result) toast('Occurrence skipped', 'info');
}

/**
 * Rest a habit on the given scheduled days: occKeys join `recurrence.exceptions`
 * in one atomic patch/one undo (as editor skip stores them), so they drop from
 * expansion — not countable or backfillable — and fully rested periods freeze.
 */
export async function restHabitOccurrences(habit: Item, occKeys: string[]): Promise<void> {
  await patchItemAtomic(
    habit.id,
    (stored) => {
      if (stored.kind !== 'habit' || !stored.recurrence) return null;
      const excepted = new Set(stored.recurrence.exceptions);
      const fresh = [...new Set(occKeys)].filter((k) => !excepted.has(k) && parseLocalDate(k));
      if (!fresh.length) return null;
      const sorted = [...fresh].sort();
      const from = parseLocalDate(sorted[0]);
      const to = parseLocalDate(sorted[sorted.length - 1]);
      if (!from || !to) return null;
      const scheduled = new Set(
        expandOccurrences(
          { ...stored, recurrence: { ...stored.recurrence, exceptions: [] } },
          startOfDay(from),
          endOfDay(to),
        ).map((o) => o.occKey),
      );
      const adding = fresh.filter((k) => scheduled.has(k));
      if (!adding.length) return null;
      const recurrence = {
        ...stored.recurrence,
        exceptions: [...stored.recurrence.exceptions, ...adding],
      };
      const patch: ItemPatch = { recurrence };
      const derived = streakPatch({ ...stored, recurrence });
      if (derived) Object.assign(patch, derived);
      return patch;
    },
    { silent: true, undoToast: 'Rest days recorded' },
  );
}

/**
 * Apply an edit to a recurring series.
 * `occurrence` edits just one occurrence, `future` splits the series,
 * `all` edits the whole series. Resolves to whether a row was written.
 */
export async function updateRecurring(
  item: Item,
  scope: 'occurrence' | 'future' | 'all',
  occKey: string,
  patch: ItemPatch,
): Promise<boolean> {
  if (scope === 'occurrence') {
    // The persisted row is the base: a draft can carry a stale rule or a series-wide edit
    // (e.g. the recurrence editor) that must not reach storage for a single occurrence. The
    // override map is read and rewritten inside the transaction, so two edits of different
    // occurrences serialize instead of each writing a map built from the same stale snapshot.
    const result = await patchItemAtomic(
      item.id,
      (stored) => {
        const rule = stored.recurrence;
        if (!rule) return null;
        // One occurrence owns only these fields; every other field belongs to the series,
        // so applying the whole patch here would re-anchor every occurrence. `status` is
        // deliberately absent: it is per-occurrence state, not an override.
        const current = rule.overrides[occKey];
        const override = {
          ...current,
          ...(patch.start ? { start: patch.start } : {}),
          ...(patch.end !== undefined ? { end: patch.end } : {}),
          ...(patch.allDay !== undefined ? { allDay: patch.allDay } : {}),
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        };
        const occurrences =
          patch.status !== undefined
            ? occurrenceStateFor(stored, occKey, patch.status, Date.now())
            : null;
        // An override with nothing left in it (status now lives in `occurrences`) is not stored.
        const overrides = { ...rule.overrides };
        if (Object.keys(override).length === 0) delete overrides[occKey];
        else overrides[occKey] = override;
        const ruleChanged = JSON.stringify(overrides) !== JSON.stringify(rule.overrides);
        if (!ruleChanged && !occurrences) return null;
        const next: ItemPatch = {};
        if (ruleChanged) next.recurrence = { ...rule, overrides };
        if (occurrences) next.occurrences = occurrences;
        return next;
      },
      { silent: true },
    );
    return result !== undefined;
  }

  if (scope === 'all') {
    await patchItem(item.id, patch, { silent: true });
    return true;
  }

  // future: split the series at occKey and apply the patch to the new tail. The head is the
  // persisted series, never the edited draft: the draft already carries the patch, and building
  // the head from it would rewrite every past occurrence with the new values.
  const stored = (await itemRepo.get(item.id)) ?? item;
  // The editor lets a plain row gain a recurrence and save "this and future". There is no
  // persisted series to split, and `splitSeries` would return the same row as both head and
  // tail — one id written twice, the draft's rule dropped, and an undo that deletes the item.
  // Apply the draft's rule and patch to the row instead, exactly as scope "all" would.
  if (!stored.recurrence) {
    const recurrence = (patch.recurrence as Item['recurrence']) ?? item.recurrence;
    await patchItem(item.id, { ...patch, ...(recurrence ? { recurrence } : {}) }, { silent: true });
    toast('Series updated', 'success');
    return true;
  }
  // Splitting at or past the series' last occurrence (a passed `until`, a consumed `count`)
  // would persist a tail that expands to zero occurrences — a phantom recurring row. Refuse it
  // and leave the series untouched, exactly as it would render unsplit.
  if (!hasOccurrenceOnOrAfter(stored, occKey)) {
    toast('Nothing to split — the series has no later occurrences', 'info');
    return false;
  }
  const { head, tail } = splitSeries(stored, occKey, newId());
  // `splitSeries` anchors the tail on the split day and hands it only the count the head
  // did not use, so a start/end/dueAt the editor left untouched must not drag the tail back
  // onto the range the head already covers.
  const tailPatch: ItemPatch = { ...patch };
  // The editor hands the whole rule back on every save, so an unchanged rule must not replace
  // the split's count-adjusted tail rule. Only a genuinely edited rule is applied to the tail.
  if (
    tailPatch.recurrence !== undefined &&
    JSON.stringify(tailPatch.recurrence) === JSON.stringify(stored.recurrence)
  ) {
    delete tailPatch.recurrence;
  }
  for (const field of ['start', 'end', 'dueAt'] as const) {
    if (tailPatch[field] === stored[field]) delete tailPatch[field];
  }
  const tailPatched: Item = {
    ...tail,
    ...tailPatch,
    id: tail.id,
    recurrence: (tailPatch.recurrence as Item['recurrence']) ?? tail.recurrence,
    updatedAt: Date.now(),
  } as Item;
  // A start-only edit keeps the shifted `end`, which can now precede the patched start. Drop
  // the end rather than persist a row whose range is inverted.
  const tailStart = tailPatched.start ? parseLocalDate(tailPatched.start) : null;
  const tailEnd = tailPatched.end ? parseLocalDate(tailPatched.end) : null;
  if (tailStart && tailEnd && tailEnd.getTime() < tailStart.getTime()) tailPatched.end = null;
  await guardedWrite(() => itemRepo.createMany([head, tailPatched]));
  // One entry: undo restores the pre-split series row and removes the tail it created, in a
  // single transaction so it cannot half-apply.
  pushUndo(`Split “${stored.title}”`, async () => {
    await itemRepo.putAndRemove([stored], [tailPatched.id]);
  });
  toast('Series split', 'success');
  return true;
}

/**
 * One prune pass for the snooze reminders a reminder list has accumulated. Snoozes append an
 * `absolute` reminder per press and nothing removed them, so the list grew without bound and
 * stale rows kept showing in the reminder editor.
 *
 * `lookbackMs` is the delivery layer's window (`LOOKBACK_MS`), not a wider grace: it is what
 * tells `pruneExpiredAbsolute` which rows a tick could still deliver, so a snooze that is past
 * but inside the window is left for the tick to fire and reclaimed by a *later* pass. Runs as a
 * boot maintenance pass, so it reads the items once and rewrites only the rows that actually
 * change; no history, undo or toast, because no user edit is being overwritten. Returns how many
 * items were rewritten.
 */
export async function pruneItemReminders(
  now: number = Date.now(),
  lookbackMs = 0,
): Promise<number> {
  const items = await itemRepo.all();
  const entries: Array<{ id: string; patch: ItemPatch }> = [];
  for (const item of items) {
    if (!item.reminders?.some((reminder) => typeof reminder.absolute === 'number')) continue;
    const reminders = pruneExpiredAbsolute(item.reminders, now, lookbackMs);
    if (reminders.length === item.reminders.length) continue;
    entries.push({ id: item.id, patch: { reminders } });
  }
  if (entries.length === 0) return 0;
  await guardedWrite(() => itemRepo.updateMany(entries));
  return entries.length;
}

export function todayOccKey(): string {
  return formatISODate(new Date());
}
