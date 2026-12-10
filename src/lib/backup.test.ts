import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_VERSION,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ITEMS,
  assertImportFileSize,
  buildBackup,
  backupToJSON,
  mergeImportedItems,
  mergeImportedLists,
  planImport,
  parseBackup,
  readTextFile,
  timestampedName,
} from './backup';
import { createItem, normalizeItem } from '@/domain/itemFactory';
import { expandOccurrences } from '@/domain/recurrence';
import type { Item, List } from '@/types';

function item(id: string, title: string): Item {
  return normalizeItem({ ...createItem({ kind: 'task', title }), id });
}

describe('backup', () => {
  it('round-trips a full backup', () => {
    const items = [item('a', 'Alpha'), item('b', 'Beta')];
    const payload = buildBackup(items, []);
    const json = backupToJSON(payload);
    const parsed = parseBackup(json);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.version).toBe(2);
    expect(parsed.items.map((i) => i.id).sort()).toEqual(['a', 'b']);
  });

  it('accepts the legacy `tasks` array shape', () => {
    const parsed = parseBackup(JSON.stringify({ version: 1, tasks: [item('x', 'Legacy')] }));
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].title).toBe('Legacy');
  });

  it('rejects a payload carrying neither items nor tasks', () => {
    expect(() => parseBackup('{"hello":"world"}')).toThrow(/not an eisenmatrix backup/i);
    expect(() => parseBackup('{}')).toThrow(/no items or tasks/i);
    expect(() => parseBackup('null')).toThrow(/not an eisenmatrix backup/i);
  });

  it('accepts a legacy payload that carries an empty items array', () => {
    const parsed = parseBackup(JSON.stringify({ version: 1, items: [] }));
    expect(parsed.version).toBe(1);
    expect(parsed.items).toEqual([]);
  });

  it('normalizes a parsed item stored without data to its kind defaults', () => {
    const parsed = parseBackup(
      JSON.stringify({
        app: 'eisenmatrix',
        version: 2,
        items: [{ id: 'no-data', kind: 'habit', title: 'Stretch' }],
      }),
    );
    const [habit] = parsed.items.map(normalizeItem);

    expect(habit.data).toEqual({
      target: { count: 1, per: 'day' },
      streak: { current: 0, best: 0, lastAt: null },
    });
  });

  it('falls back to task for an unknown kind and coerces non-array shape fields', () => {
    const parsed = parseBackup(
      JSON.stringify({
        app: 'eisenmatrix',
        version: 2,
        items: [
          {
            id: 'bad',
            kind: 'bogus',
            title: 'Bad',
            status: 'weird',
            reminders: { x: 1 },
            tags: 'nope',
            checklist: 5,
            occurrences: [1],
          },
        ],
      }),
    );

    expect(parsed.invalid).toBe(0);
    const [bad] = parsed.items.map(normalizeItem);

    expect(bad.kind).toBe('task');
    expect(bad.status).toBe('todo');
    expect(bad.reminders).toEqual([]);
    expect(bad.tags).toEqual([]);
    expect(bad.checklist).toEqual([]);
    expect(bad.occurrences).toEqual({});
  });

  it('counts non-object entries as invalid instead of throwing', () => {
    const parsed = parseBackup(
      JSON.stringify({
        app: 'eisenmatrix',
        version: 2,
        items: [1, null, 'nope', { id: 'ok', kind: 'task', title: 'Fine' }],
      }),
    );

    expect(parsed.invalid).toBe(3);
    expect(parsed.items.map((i) => i.id)).toEqual(['ok']);
  });

  it('counts an item without an id as invalid', () => {
    const parsed = parseBackup(
      JSON.stringify({ app: 'eisenmatrix', version: 2, items: [{ kind: 'task', title: 'No id' }] }),
    );

    expect(parsed.invalid).toBe(1);
    expect(parsed.items).toEqual([]);
  });

  it('coerces a malformed recurrence rule into a complete rule that expands without throwing', () => {
    const parsed = parseBackup(
      JSON.stringify({
        app: 'eisenmatrix',
        version: 2,
        items: [
          {
            id: 'rec-1',
            kind: 'task',
            title: 'Weekly',
            start: '2024-01-01',
            recurrence: { freq: 'weekly' },
          },
        ],
      }),
    );

    expect(parsed.invalid).toBe(0);
    const [item] = parsed.items.map(normalizeItem);
    expect(item.recurrence).toEqual({
      freq: 'weekly',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    });

    const from = new Date('2024-01-01T00:00:00');
    const to = new Date('2024-01-07T23:59:59');
    expect(() => expandOccurrences(item, from, to)).not.toThrow();
    expect(expandOccurrences(item, from, to).map((o) => o.occKey)).toEqual(['2024-01-01']);
  });

  describe('malformed occurrence overrides', () => {
    function importItem(overrides: unknown) {
      return parseBackup(
        JSON.stringify({
          app: 'eisenmatrix',
          version: 2,
          items: [
            {
              id: 'ov',
              kind: 'task',
              title: 'Weekly',
              start: '2026-03-02T09:00',
              recurrence: { freq: 'weekly', overrides },
            },
          ],
        }),
      );
    }

    function expand(overrides: unknown) {
      const parsed = importItem(overrides);
      expect(parsed.invalid).toBe(0);
      const [item] = parsed.items.map(normalizeItem);
      const from = new Date('2026-03-01T00:00:00');
      const to = new Date('2026-03-31T23:59:59');
      return { item, occurrences: expandOccurrences(item, from, to) };
    }

    it('drops an override whose start is a number, keeping the rest of the item', () => {
      const { item, occurrences } = expand({ '2026-03-09': { start: 5 } });

      expect(item.recurrence?.overrides).toEqual({});
      const starts = occurrences.map((o) => o.start);
      expect(starts.every((start) => typeof start === 'string')).toBe(true);
      expect(starts).not.toContain(5);
    });

    it('drops an override whose status is not a valid occurrence status', () => {
      const { item } = expand({ '2026-03-09': { status: 'bogus' } });
      expect(item.recurrence?.overrides).toEqual({});
    });

    it('drops an override whose title is not a string', () => {
      const { item } = expand({ '2026-03-09': { title: 7 } });
      expect(item.recurrence?.overrides).toEqual({});
    });

    it('keeps a valid override and drops its unknown fields', () => {
      const { item } = expand({
        '2026-03-09': { start: '2026-03-09T10:00', status: 'done', bogus: true },
      });

      expect(item.recurrence?.overrides).toEqual({
        '2026-03-09': { start: '2026-03-09T10:00', status: 'done' },
      });
    });

    it('drops only the malformed entry when a valid one shares the map', () => {
      const { item } = expand({
        '2026-03-09': { start: 5 },
        '2026-03-16': { title: 'Moved' },
      });

      expect(item.recurrence?.overrides).toEqual({ '2026-03-16': { title: 'Moved' } });
    });

    it('never lets a non-string start reach the useOccurrences sort', () => {
      const { occurrences } = expand({ '2026-03-09': { start: 5 } });

      expect(() =>
        occurrences.sort((a, b) => {
          const aTime = a.start ?? a.occKey;
          const bTime = b.start ?? b.occKey;
          return aTime.localeCompare(bTime);
        }),
      ).not.toThrow();
      expect(occurrences.every((o) => o.start === null || typeof o.start === 'string')).toBe(true);
    });
  });

  describe('list validation on import', () => {
    const payloadWithLists = (lists: unknown) =>
      JSON.stringify({ app: 'eisenmatrix', version: 2, items: [], lists });

    it('rejects the original reproduction payload instead of returning it verbatim', () => {
      const parsed = parseBackup(
        payloadWithLists([{ id: 'l1', name: 12345, color: {}, nested: { deep: [1, 2, 3] } }]),
      );

      expect(parsed.lists).toEqual([]);
      expect(parsed.invalidLists).toBe(1);
      expect(parsed.invalid).toBe(0);
    });

    it('imports valid neighbouring lists and counts rejects separately from items', () => {
      const parsed = parseBackup(
        payloadWithLists([
          1,
          null,
          { id: 'bad', name: '   ' },
          { id: 'good', name: 'Good', kind: 'shopping', color: '#112233', order: 3 },
        ]),
      );

      expect(parsed.invalidLists).toBe(3);
      expect(parsed.invalid).toBe(0);
      expect(parsed.lists).toHaveLength(1);
      expect(parsed.lists[0]).toMatchObject({
        id: 'good',
        name: 'Good',
        kind: 'shopping',
        color: '#112233',
        order: 3,
      });
    });

    it('applies creation defaults and drops unknown keys on an imported list', () => {
      const before = Date.now();
      const parsed = parseBackup(
        payloadWithLists([
          {
            id: 'l1',
            name: '  Groceries  ',
            kind: 'bogus',
            color: {},
            icon: 42,
            order: 'first',
            archivedAt: 'never',
            createdAt: 'then',
            updatedAt: {},
            nested: { deep: [1, 2, 3] },
            bogus: true,
          },
        ]),
      );
      const after = Date.now();

      expect(parsed.invalidLists).toBe(0);
      expect(parsed.lists).toHaveLength(1);
      const [list] = parsed.lists;
      expect(list).toMatchObject({
        id: 'l1',
        name: 'Groceries',
        kind: 'project',
        color: 'accent',
        icon: 'list',
        order: 0,
        archivedAt: null,
      });
      expect(list.createdAt).toBeGreaterThanOrEqual(before);
      expect(list.createdAt).toBeLessThanOrEqual(after);
      expect(list.updatedAt).toBeGreaterThanOrEqual(before);
      expect(list.updatedAt).toBeLessThanOrEqual(after);
      expect('nested' in list).toBe(false);
      expect('bogus' in list).toBe(false);
    });
  });

  it('counts an item whose recurrence has an unknown frequency as invalid', () => {
    const parsed = parseBackup(
      JSON.stringify({
        app: 'eisenmatrix',
        version: 2,
        items: [{ id: 'rec-2', kind: 'task', title: 'Hourly', recurrence: { freq: 'hourly' } }],
      }),
    );

    expect(parsed.invalid).toBe(1);
    expect(parsed.items).toEqual([]);
  });

  describe('payload identity and version', () => {
    it('rejects a payload produced by another app', () => {
      const json = JSON.stringify({ app: 'other-app', version: 2, items: [item('a', 'Alpha')] });
      expect(() => parseBackup(json)).toThrow(/not an eisenmatrix backup/i);
    });

    it('rejects a too-new format version', () => {
      const json = JSON.stringify({ app: 'eisenmatrix', version: 3, items: [] });
      expect(() => parseBackup(json)).toThrow(/format v3/i);
    });

    it('accepts an older format version carrying the app marker', () => {
      const parsed = parseBackup(
        JSON.stringify({ app: 'eisenmatrix', version: 1, items: [item('v1', 'Older')] }),
      );
      expect(parsed.version).toBe(1);
      expect(parsed.items.map((i) => i.id)).toEqual(['v1']);
    });

    it('accepts a payload with no app or version field', () => {
      const parsed = parseBackup(JSON.stringify({ items: [item('bare', 'Bare')] }));
      expect(parsed.version).toBe(1);
      expect(parsed.items.map((i) => i.id)).toEqual(['bare']);
    });

    it('still returns the current version for a valid payload', () => {
      const parsed = parseBackup(backupToJSON(buildBackup([item('a', 'Alpha')], [])));
      expect(parsed.version).toBe(BACKUP_VERSION);
      expect(parsed.items.map((i) => i.id)).toEqual(['a']);
    });
  });

  it('plans imports per strategy with kind totals, possible duplicates, first 10', () => {
    const at = (id: string, title: string, start: string) => ({ ...item(id, title), start });
    const existing = [at('a', 'Alpha', '2026-01-01'), at('b', 'Beta', '2026-01-01')];
    const habit = normalizeItem(createItem({ kind: 'habit', title: 'Stretch' }));
    Object.assign(habit, { id: 'n3', start: '2026-01-03' });
    const incoming = [
      at('a', 'Alpha v2', '2026-01-01'),
      at('n1', 'Alpha', '2026-01-01'),
      at('n2', 'Alpha', '2026-01-02'),
      habit,
    ];
    const skip = planImport(existing, incoming, 'skip', 2);
    expect(skip.merge).toMatchObject({ skipped: 1, overwritten: 0, duplicated: 0 });
    expect(skip.merge.toPut).toHaveLength(3);
    expect(planImport(existing, incoming, 'overwrite').merge.overwritten).toBe(1);
    expect(planImport(existing, incoming, 'duplicate').merge.duplicated).toBe(1);
    expect(skip.byKind).toEqual({ task: 3, habit: 1 });
    expect(skip.possibleDuplicates.map((i) => i.id)).toEqual(['n1']);
    expect({ total: skip.total, invalid: skip.invalid }).toEqual({ total: 4, invalid: 2 });
    expect(
      planImport([], [...incoming, ...incoming, ...incoming], 'skip').firstTitles,
    ).toHaveLength(10);
  });

  it('resolves import conflicts by strategy', () => {
    const existing = [item('a', 'Alpha'), item('b', 'Beta')];
    const incoming = [item('a', 'Alpha v2'), item('c', 'Gamma')];

    const skip = mergeImportedItems(existing, incoming, 'skip');
    expect(skip.toPut.map((i) => i.id)).toEqual(['c']);
    expect(skip.skipped).toBe(1);

    const overwrite = mergeImportedItems(existing, incoming, 'overwrite');
    expect(overwrite.toPut.map((i) => i.title)).toEqual(['Alpha v2', 'Gamma']);
    expect(overwrite.overwritten).toBe(1);

    const duplicate = mergeImportedItems(existing, incoming, 'duplicate');
    expect(duplicate.duplicated).toBe(1);
    expect(duplicate.toPut.map((i) => i.id)).not.toContain('a');
    expect(duplicate.toPut).toHaveLength(2);
  });

  describe('mergeImportedLists', () => {
    const list = (id: string, name: string, order = 0): List => ({
      id,
      name,
      kind: 'project',
      color: 'accent',
      icon: 'list',
      order,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1,
    });

    it('resolves list conflicts by strategy and always creates new-id lists', () => {
      const existing = [list('a', 'Alpha'), list('b', 'Beta', 1)];
      const incoming = [list('a', 'Alpha v2', 9), list('c', 'Gamma', 2)];

      const skip = mergeImportedLists(existing, incoming, 'skip');
      expect(skip.toPut.map((l) => l.id)).toEqual(['c']);
      expect(skip.skipped).toBe(1);
      expect(skip.overwritten).toBe(0);
      expect(skip.duplicated).toBe(0);
      expect(skip.idMap.size).toBe(0);

      const overwrite = mergeImportedLists(existing, incoming, 'overwrite');
      expect(overwrite.toPut.map((l) => l.name)).toEqual(['Alpha v2', 'Gamma']);
      expect(overwrite.overwritten).toBe(1);
      expect(overwrite.idMap.size).toBe(0);

      const duplicate = mergeImportedLists(existing, incoming, 'duplicate');
      expect(duplicate.duplicated).toBe(1);
      expect(duplicate.toPut).toHaveLength(2);
      expect(duplicate.toPut.map((l) => l.id)).not.toContain('a');
      expect(duplicate.toPut[1].id).toBe('c');
      const newIdForA = duplicate.idMap.get('a');
      expect(newIdForA).toBeDefined();
      expect(duplicate.toPut[0].id).toBe(newIdForA);
      expect(duplicate.toPut[0]).toMatchObject({ name: 'Alpha v2', order: 9 });
    });

    it('maps a duplicated list id to one canonical new id', () => {
      const duplicate = mergeImportedLists(
        [list('a', 'Alpha')],
        [list('a', 'Alpha v2'), list('a', 'Alpha v3')],
        'duplicate',
      );
      expect(duplicate.duplicated).toBe(2);
      expect(new Set(duplicate.toPut.map((l) => l.id)).size).toBe(1);
      expect(duplicate.toPut[0].id).not.toBe('a');
    });
  });

  it('builds timestamped filenames', () => {
    expect(timestampedName('eisenmatrix-backup', 'json')).toMatch(
      /^eisenmatrix-backup-\d{4}-\d{2}-\d{2}\.json$/,
    );
  });

  it.each([
    ['America/New_York', '2026-12-08T01:00:00Z', '2026-12-07'],
    ['Asia/Tokyo', '2026-12-07T23:00:00Z', '2026-12-08'],
  ])('uses the local date in export filenames in %s', (zone, instant, expectedDate) => {
    vi.stubEnv('TZ', zone);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(instant));
      expect(timestampedName('eisenmatrix-backup', 'json')).toBe(
        `eisenmatrix-backup-${expectedDate}.json`,
      );
      expect(timestampedName('eisenmatrix-items', 'csv')).toBe(
        `eisenmatrix-items-${expectedDate}.csv`,
      );
      expect(timestampedName('eisenmatrix-calendar', 'ics')).toBe(
        `eisenmatrix-calendar-${expectedDate}.ics`,
      );
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  describe('parentId remapping on duplicate', () => {
    const parent = { ...item('p', 'Parent'), parentId: null };
    const child = { ...item('c', 'Child'), parentId: 'p' };

    it('repoints a duplicated child at the duplicated parent', () => {
      const { toPut, duplicated } = mergeImportedItems(
        [parent, child],
        [parent, child],
        'duplicate',
      );
      expect(duplicated).toBe(2);

      const dupParent = toPut.find((i) => i.title === 'Parent');
      const dupChild = toPut.find((i) => i.title === 'Child');
      expect(dupParent?.id).not.toBe('p');
      expect(dupChild?.id).not.toBe('c');
      expect(dupChild?.parentId).toBe(dupParent?.id);
    });

    it('repoints when the child precedes the parent in the incoming array', () => {
      const { toPut } = mergeImportedItems([parent, child], [child, parent], 'duplicate');
      const dupParent = toPut.find((i) => i.title === 'Parent');
      expect(toPut.find((i) => i.title === 'Child')?.parentId).toBe(dupParent?.id);
    });

    it('keeps the original parentId when the parent is not in the incoming set', () => {
      const orphanChild = { ...item('c', 'Child'), parentId: 'live-parent' };
      const { toPut } = mergeImportedItems(
        [item('live-parent', 'Live Parent'), orphanChild],
        [orphanChild],
        'duplicate',
      );

      const dupChild = toPut.find((i) => i.title === 'Child');
      expect(dupChild?.id).not.toBe('c');
      expect(dupChild?.parentId).toBe('live-parent');
    });

    it('keeps the parentId when the incoming parent is not itself duplicated', () => {
      const freshParent = { ...item('new-p', 'Fresh Parent'), parentId: null };
      const incomingChild = { ...item('new-c', 'Child'), parentId: 'new-p' };
      const { toPut } = mergeImportedItems(
        [parent, child],
        [freshParent, incomingChild],
        'duplicate',
      );

      expect(toPut.map((i) => i.title)).toEqual(['Fresh Parent', 'Child']);
      expect(toPut[1].parentId).toBe('new-p');
    });

    it('repoints a fresh-id child at the duplicated parent', () => {
      const freshChild = { ...item('new-c', 'Child'), parentId: 'p' };
      const { toPut, duplicated } = mergeImportedItems([parent], [parent, freshChild], 'duplicate');
      expect(duplicated).toBe(1);

      const dupParent = toPut.find((i) => i.title === 'Parent');
      const keptChild = toPut.find((i) => i.title === 'Child');
      expect(keptChild?.id).toBe('new-c');
      expect(dupParent?.id).not.toBe('p');
      expect(keptChild?.parentId).toBe(dupParent?.id);
      expect(keptChild?.parentId).not.toBe('p');
    });

    it('resolves a parent that appears twice in the payload to one canonical target', () => {
      const dupPayload = { ...parent, title: 'Parent Again' };
      const freshChild = { ...item('new-c', 'Child'), parentId: 'p' };
      const { toPut, duplicated } = mergeImportedItems(
        [parent],
        [parent, dupPayload, freshChild],
        'duplicate',
      );
      expect(duplicated).toBe(2);

      const targetIds = new Set(toPut.map((i) => i.parentId).filter(Boolean));
      expect(targetIds.size).toBe(1);
      expect(targetIds.has('p')).toBe(false);
    });

    it('leaves skip and overwrite parentIds untouched', () => {
      const skip = mergeImportedItems([parent, child], [parent, child], 'skip');
      expect(skip.toPut).toEqual([]);

      const overwrite = mergeImportedItems([parent, child], [parent, child], 'overwrite');
      expect(overwrite.toPut.map((i) => i.id)).toEqual(['p', 'c']);
      expect(overwrite.toPut[1].parentId).toBe('p');
    });
  });
});

describe('import size and count guards', () => {
  it('caps imports at 25 MB and 50,000 items', () => {
    expect(MAX_IMPORT_BYTES).toBe(25 * 1024 * 1024);
    expect(MAX_IMPORT_ITEMS).toBe(50_000);
  });

  it('rejects a file above the size limit, naming its size and the limit', () => {
    const oversized = { size: MAX_IMPORT_BYTES + 1024 * 1024 } as File;
    expect(() => assertImportFileSize(oversized)).toThrow(/26\.0 MB/);
    expect(() => assertImportFileSize(oversized)).toThrow(/limit is 25 MB/);
  });

  it('allows a file exactly at the size limit', () => {
    expect(() => assertImportFileSize({ size: MAX_IMPORT_BYTES } as File)).not.toThrow();
  });

  it('rejects an oversized file in readTextFile before any FileReader read', async () => {
    let reads = 0;
    class SpyFileReader {
      onload: ((event: { target: { result: unknown } }) => void) | null = null;
      onerror: (() => void) | null = null;
      readAsText(): void {
        reads++;
        this.onload?.({ target: { result: 'content' } });
      }
    }
    vi.stubGlobal('FileReader', SpyFileReader);
    try {
      const oversized = { size: MAX_IMPORT_BYTES + 1024 * 1024 } as File;
      await expect(readTextFile(oversized)).rejects.toThrow(/26\.0 MB.*25 MB/);
      expect(reads).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a backup with more than the item limit, naming count and limit', () => {
    const rawItems = Array.from({ length: MAX_IMPORT_ITEMS + 1 }, (_, i) => ({
      id: `bulk-${i}`,
      kind: 'task',
      title: `Bulk ${i}`,
    }));
    const json = JSON.stringify({ app: 'eisenmatrix', version: 2, items: rawItems, lists: [] });
    expect(() => parseBackup(json)).toThrow(/50001/);
    expect(() => parseBackup(json)).toThrow(/50000/);
  });
});

describe('readTextFile', () => {
  function stubFileReader(mode: 'resolve' | 'reject', result: unknown = 'content'): void {
    class FakeFileReader {
      onload: ((event: { target: { result: unknown } }) => void) | null = null;
      onerror: (() => void) | null = null;
      error: unknown = new Error('read failed');
      readAsText(): void {
        if (mode === 'reject') this.onerror?.();
        else this.onload?.({ target: { result } });
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves with the reader result', async () => {
    stubFileReader('resolve', 'file body');
    await expect(readTextFile({} as File)).resolves.toBe('file body');
  });

  it('resolves with an empty string when the reader yields no result', async () => {
    stubFileReader('resolve', null);
    await expect(readTextFile({} as File)).resolves.toBe('');
  });

  it('rejects with the reader error', async () => {
    stubFileReader('reject');
    await expect(readTextFile({} as File)).rejects.toThrow('read failed');
  });
});
