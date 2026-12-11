import Dexie from 'dexie';
import { normalizeItem } from '@/domain/itemFactory';
import type { BaseItem, Item, ItemData, ItemKind, List } from '@/types';
import { getDb, type BackupEntry, type ReminderFailureEntry } from './schema';

export type ItemPatch = Partial<Omit<BaseItem, 'id' | 'kind'>> & { data?: ItemData };

export async function ensureDbOpen(): Promise<void> {
  await getDb().open();
}

function readItem(item: Item): Item {
  return normalizeItem(item);
}

function readItems(items: Item[]): Item[] {
  return items.map(readItem);
}

function mergeItem(existing: Item, patch: ItemPatch): Item {
  const next = {
    ...existing,
    ...patch,
    data: patch.data ?? existing.data,
    updatedAt: patch.updatedAt ?? Date.now(),
  } as Item;
  return next;
}

export async function collectDescendantIds(id: string): Promise<string[]> {
  const db = getDb();
  const ids: string[] = [];
  const visited = new Set<string>([id]);
  let frontier = [id];
  while (frontier.length > 0) {
    const children = await db.items.where('parentId').anyOf(frontier).toArray();
    const next: string[] = [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      ids.push(child.id);
      next.push(child.id);
    }
    frontier = next;
  }
  return ids;
}

export const itemRepo = {
  async all(): Promise<Item[]> {
    return readItems(await getDb().items.toArray());
  },

  async get(id: string): Promise<Item | undefined> {
    const item = await getDb().items.get(id);
    return item ? readItem(item) : undefined;
  },

  async create(item: Item): Promise<Item> {
    await getDb().items.put(item);
    return item;
  },

  async createMany(items: Item[]): Promise<void> {
    await getDb().items.bulkPut(items);
  },

  async update(id: string, patch: ItemPatch): Promise<Item | undefined> {
    const existing = await getDb().items.get(id);
    if (!existing) return undefined;
    const next = mergeItem(existing, patch);
    await getDb().items.put(next);
    return next;
  },

  async updateAtomic(
    id: string,
    build: (existing: Item) => ItemPatch | null,
  ): Promise<{ before: Item; after: Item } | undefined> {
    const db = getDb();
    let result: { before: Item; after: Item } | undefined;
    await db.transaction('rw', db.items, async () => {
      const existing = await db.items.get(id);
      if (!existing) return;
      const before = readItem(existing);
      const patch = build(before);
      if (!patch) return;
      const after = mergeItem(existing, patch);
      await db.items.put(after);
      result = { before, after };
    });
    return result;
  },

  async updateMany(entries: Array<{ id: string; patch: ItemPatch }>): Promise<void> {
    await getDb().transaction('rw', getDb().items, async () => {
      for (const { id, patch } of entries) {
        await this.update(id, patch);
      }
    });
  },

  async remove(id: string): Promise<void> {
    await getDb().items.delete(id);
  },

  async removeMany(ids: string[]): Promise<void> {
    await getDb().items.bulkDelete(ids);
  },

  /** Put and delete rows in one transaction, so a two-row undo cannot half-apply. */
  async putAndRemove(put: Item[], remove: string[]): Promise<void> {
    const db = getDb();
    await db.transaction('rw', db.items, async () => {
      if (put.length) await db.items.bulkPut(put);
      if (remove.length) await db.items.bulkDelete(remove);
    });
  },

  async collectDescendants(id: string): Promise<Item[]> {
    const ids = await collectDescendantIds(id);
    const descendants = await getDb().items.bulkGet(ids);
    return readItems(descendants.filter((item): item is Item => Boolean(item)));
  },

  async removeWithChildren(id: string): Promise<void> {
    const db = getDb();
    await db.transaction('rw', db.items, async () => {
      const descendants = await collectDescendantIds(id);
      await db.items.bulkDelete([id, ...descendants]);
    });
  },

  async byKind(kind: ItemKind): Promise<Item[]> {
    return readItems(await getDb().items.where('kind').equals(kind).toArray());
  },

  async byList(listId: string): Promise<Item[]> {
    return readItems(await getDb().items.where('listId').equals(listId).toArray());
  },

  async children(parentId: string): Promise<Item[]> {
    return readItems(await getDb().items.where('parentId').equals(parentId).toArray());
  },

  async query(predicate: (item: Item) => boolean): Promise<Item[]> {
    return readItems(await getDb().items.toArray()).filter(predicate);
  },

  /** Bulk soft-delete (archive) or restore. */
  async setArchived(ids: string[], archived: boolean): Promise<void> {
    const ts = Date.now();
    await getDb()
      .items.where('id')
      .anyOf(ids)
      .modify({ archivedAt: archived ? ts : null, updatedAt: ts });
  },

  async replaceAll(items: Item[]): Promise<void> {
    const db = getDb();
    await db.transaction('rw', db.items, async () => {
      await db.items.clear();
      await db.items.bulkPut(items);
    });
  },

  async count(): Promise<number> {
    return getDb().items.count();
  },
};

export const listRepo = {
  async all(): Promise<List[]> {
    return getDb().lists.orderBy('order').toArray();
  },
  async create(list: List): Promise<List> {
    await getDb().lists.put(list);
    return list;
  },
  async createMany(lists: List[]): Promise<void> {
    await getDb().lists.bulkPut(lists);
  },
  async update(id: string, patch: Partial<List>): Promise<void> {
    await getDb().lists.update(id, { ...patch, updatedAt: Date.now() });
  },
  async remove(id: string): Promise<void> {
    await getDb().lists.delete(id);
  },
  async replaceAll(lists: List[]): Promise<void> {
    const db = getDb();
    await db.transaction('rw', db.lists, async () => {
      await db.lists.clear();
      await db.lists.bulkPut(lists);
    });
  },
};

/** Replace items+lists in one transaction (#49 restore/rollback). */
export const dataRepo = {
  async replaceBoth(items: Item[], lists: List[]): Promise<void> {
    const db = getDb();
    await db.transaction('rw', [db.items, db.lists], async () => {
      await db.items.clear();
      await db.lists.clear();
      if (lists.length) await db.lists.bulkPut(lists);
      if (items.length) await db.items.bulkPut(items);
    });
  },
};

export const settingsRepo = {
  async get<T>(key: string, fallback: T): Promise<T> {
    const row = await getDb().settings.get(key);
    return row === undefined ? fallback : (row.value as T);
  },
  async set(key: string, value: unknown): Promise<void> {
    await getDb().settings.put({ key, value });
  },
  async merge<T extends object>(
    key: string,
    patch: Partial<T>,
    fallback: T = {} as T,
  ): Promise<void> {
    const db = getDb();
    await db.transaction('rw', db.settings, async () => {
      const row = await db.settings.get(key);
      const base = (row?.value ?? fallback) as T;
      await db.settings.put({ key, value: { ...base, ...patch } });
    });
  },
  async remove(key: string): Promise<void> {
    await getDb().settings.delete(key);
  },
  async all(): Promise<Record<string, unknown>> {
    const rows = await getDb().settings.toArray();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  },
};

export const reminderLogRepo = {
  async wasFired(itemId: string, occKey: string): Promise<boolean> {
    const count = await getDb()
      .reminderLog.where('[itemId+occKey]')
      .equals([itemId, occKey])
      .count();
    return count > 0;
  },
  async record(itemId: string, occKey: string, firedAt = Date.now()): Promise<boolean> {
    try {
      await getDb().reminderLog.add({ itemId, occKey, firedAt });
      return true;
    } catch (error) {
      if (error instanceof Dexie.ConstraintError) return false;
      throw error;
    }
  },
  async clear(): Promise<void> {
    await getDb().reminderLog.clear();
  },
  async pruneBefore(timestamp: number): Promise<number> {
    return getDb().reminderLog.where('firedAt').below(timestamp).delete();
  },
};

export const reminderFailureRepo = {
  /**
   * Upsert the failure for one reminder: repeated undeliverable ticks refresh `attemptedAt`
   * rather than appending a row, so the key stays unique and the pending count stays honest.
   */
  async record(
    entry: Omit<ReminderFailureEntry, 'id' | 'attemptedAt'> & { attemptedAt?: number },
  ): Promise<void> {
    const db = getDb();
    const attemptedAt = entry.attemptedAt ?? Date.now();
    await db.transaction('rw', db.reminderFailures, async () => {
      const existing = await db.reminderFailures
        .where('[itemId+dedupeKey]')
        .equals([entry.itemId, entry.dedupeKey])
        .first();
      if (existing?.id != null) {
        await db.reminderFailures.update(existing.id, { attemptedAt });
        return;
      }
      await db.reminderFailures.add({ ...entry, attemptedAt });
    });
  },
  async clear(itemId: string, dedupeKey: string): Promise<number> {
    return getDb()
      .reminderFailures.where('[itemId+dedupeKey]')
      .equals([itemId, dedupeKey])
      .delete();
  },
  async count(): Promise<number> {
    return getDb().reminderFailures.count();
  },
  async all(): Promise<ReminderFailureEntry[]> {
    return getDb().reminderFailures.orderBy('attemptedAt').toArray();
  },
  async clearAll(): Promise<void> {
    await getDb().reminderFailures.clear();
  },
  async pruneBefore(timestamp: number): Promise<number> {
    return getDb().reminderFailures.where('attemptedAt').below(timestamp).delete();
  },
};

export const backupRepo = {
  async add(reason: string, payload: string, createdAt = Date.now()): Promise<number> {
    return getDb().backups.add({ reason, payload, createdAt });
  },
  async all(): Promise<BackupEntry[]> {
    return getDb().backups.orderBy('createdAt').reverse().toArray();
  },
  async latest(): Promise<BackupEntry | undefined> {
    const all = await getDb().backups.orderBy('createdAt').reverse().toArray();
    return all[0];
  },
  async remove(id: number): Promise<void> {
    await getDb().backups.delete(id);
  },
  async prune(keep: number): Promise<void> {
    const all = await getDb().backups.orderBy('createdAt').reverse().toArray();
    const stale = all.slice(keep);
    await getDb().backups.bulkDelete(stale.map((b) => b.id!).filter(Boolean));
  },
};

export const resetRepo = {
  /** Clears user data in one transaction, so a failed clear rolls back every table. */
  async clearUserData(): Promise<void> {
    const db = getDb();
    await db.transaction(
      'rw',
      [db.items, db.lists, db.reminderLog, db.reminderFailures],
      async () => {
        await db.items.clear();
        await db.lists.clear();
        await db.reminderLog.clear();
        await db.reminderFailures.clear();
      },
    );
  },
};
