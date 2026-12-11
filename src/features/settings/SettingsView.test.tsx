// @vitest-environment jsdom
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SettingsView } from './SettingsView';
import { db } from '@/db/schema';
import {
  backupRepo,
  itemRepo,
  listRepo,
  reminderFailureRepo,
  reminderLogRepo,
  resetRepo,
  settingsRepo,
} from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import { useUiStore } from '@/store/useUiStore';
import { DEFAULT_SETTINGS, type AppSettings, type List } from '@/types';
import { LEGACY_MIGRATION_KEY, LEGACY_MIGRATION_VERSION } from '@/db/migrations/legacyTasks';
import { MAX_IMPORT_BYTES, MAX_IMPORT_ITEMS, buildBackup, parseBackup } from '@/lib/backup';
import { QUOTA_MESSAGE, resetQuotaNotifications } from '@/lib/quota';
import { formatDisplayDate, formatISODateTime } from '@/lib/date';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// `*Throws` separates "no failure configured" from "fail with this exact value", so the
// `undefined` and `null` rejection cases are reachable.
const picked = vi.hoisted(() => ({
  file: null as File | null,
  pickCalls: 0,
  readCalls: 0,
  readText: null as string | null,
  readThrows: false,
  readError: undefined as unknown,
  pickThrows: false,
  pickError: undefined as unknown,
}));

const downloads = vi.hoisted(() => ({ files: [] as string[] }));

vi.mock('@/lib/backup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/backup')>();
  return {
    ...actual,
    downloadFile: (filename: string) => {
      downloads.files.push(filename);
    },
    pickFile: async () => {
      picked.pickCalls += 1;
      if (picked.pickThrows) throw picked.pickError;
      return picked.file;
    },
    readTextFile: async (file: File) => {
      picked.readCalls += 1;
      if (picked.readThrows) throw picked.readError;
      if (picked.readText !== null) return picked.readText;
      return actual.readTextFile(file);
    },
  };
});

const migration = vi.hoisted(() => ({
  rejects: false,
  error: undefined as unknown,
  calls: 0,
}));

vi.mock('@/db/migrations/legacyTasks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/migrations/legacyTasks')>();
  return {
    ...actual,
    runLegacyMigration: async () => {
      migration.calls += 1;
      if (migration.rejects) throw migration.error;
      return { migrated: false, count: 0, backupCreated: false };
    },
  };
});

const VALID_CSV = ['id,kind,title,status', 'csv-1,task,Imported task,todo', ''].join('\r\n');

interface Mounted {
  host: HTMLElement;
  root: Root;
}

async function mountSettings(): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<SettingsView />);
  });
  return { host, root };
}

async function unmount({ host, root }: Mounted): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

/**
 * Flushes real macrotasks inside `act` so FileReader callbacks, Dexie writes and the
 * React commit that renders their result all run before the caller continues. A fixed
 * number of turns keeps this independent of machine load; nothing is asserted on it.
 */
async function drain(turns = 12): Promise<void> {
  for (let turn = 0; turn < turns; turn++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}
async function confirmPreview(host: HTMLElement): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const btn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Confirm import',
    );
    if (btn) {
      await act(async () => btn.click());
      return;
    }
    if (messages().some((m) => m.startsWith('Import failed'))) return;
    await drain(1);
  }
}

async function clickImportCSV(host: HTMLElement): Promise<void> {
  const button = Array.from(host.querySelectorAll('button')).find(
    (el) => el.textContent?.trim() === 'Import CSV',
  );
  expect(button).toBeDefined();
  const before = picked.pickCalls;
  await act(async () => {
    button!.click();
  });
  await vi.waitFor(() => expect(picked.pickCalls).toBe(before + 1));
  await confirmPreview(host);
}

async function clickImportJSON(host: HTMLElement): Promise<void> {
  const button = Array.from(host.querySelectorAll('button')).find(
    (el) => el.textContent?.trim() === 'Import JSON',
  );
  expect(button).toBeDefined();
  const before = picked.pickCalls;
  await act(async () => {
    button!.click();
  });
  await vi.waitFor(() => expect(picked.pickCalls).toBe(before + 1));
  await confirmPreview(host);
}

function messages(): string[] {
  return useUiStore.getState().toasts.map((t) => t.message);
}

function tones(): string[] {
  return useUiStore.getState().toasts.map((t) => t.tone);
}

beforeEach(async () => {
  await db.items.clear();
  resetQuotaNotifications();
  downloads.files.length = 0;
  picked.file = new File([VALID_CSV], 'items.csv', { type: 'text/csv' });
  picked.readCalls = 0;
  picked.readText = null;
  picked.readThrows = false;
  picked.readError = undefined;
  picked.pickThrows = false;
  picked.pickError = undefined;
  picked.pickCalls = 0;
  migration.rejects = false;
  migration.error = undefined;
  migration.calls = 0;
  useUiStore.setState({ theme: 'system', toasts: [], undoStack: [] });
});

afterEach(async () => {
  // Drain before restoring mocks so no import started by this test can land in the next one.
  await drain();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.delete();
});

describe('SettingsView CSV import', () => {
  it('reports the import and shows the summary on success', async () => {
    const mounted = await mountSettings();
    await clickImportCSV(mounted.host);

    await vi.waitFor(() => expect(messages()).toContain('CSV imported'));
    await vi.waitFor(async () => expect((await itemRepo.all()).length).toBe(1));
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('Import complete'));
    await drain();

    expect(tones().every((tone) => tone !== 'error')).toBe(true);
    expect((await itemRepo.all()).map((i) => i.title)).toEqual(['Imported task']);
    await unmount(mounted);
  });

  it('shows an error toast and no success toast when the file cannot be read', async () => {
    picked.readThrows = true;
    picked.readError = new Error('could not read file');
    const mounted = await mountSettings();
    await clickImportCSV(mounted.host);

    await vi.waitFor(() => expect(messages()).toEqual(['Import failed: could not read file']));
    await drain();

    expect(tones()).toEqual(['error']);
    expect(mounted.host.textContent).not.toContain('Import complete');
    expect(await itemRepo.all()).toHaveLength(0);
    await unmount(mounted);
  });

  it('shows an error toast and no success toast when persisting fails', async () => {
    vi.spyOn(itemRepo, 'createMany').mockRejectedValue(new Error('database is full'));
    const mounted = await mountSettings();
    await clickImportCSV(mounted.host);

    await vi.waitFor(() => expect(messages()).toEqual(['Import failed: database is full']));
    await drain();

    expect(tones()).toEqual(['error']);
    expect(mounted.host.textContent).not.toContain('Import complete');
    await unmount(mounted);
  });

  it('shows an error toast when the file picker rejects', async () => {
    picked.pickThrows = true;
    picked.pickError = new Error('picker exploded');
    const mounted = await mountSettings();
    await clickImportCSV(mounted.host);

    await vi.waitFor(() => expect(messages()).toEqual(['Import failed: picker exploded']));
    await drain();

    expect(tones()).toEqual(['error']);
    expect(mounted.host.textContent).not.toContain('Import complete');
    await unmount(mounted);
  });

  it.each([
    ['null', null, 'Import failed: Unknown error'],
    ['undefined', undefined, 'Import failed: Unknown error'],
    ['a bare string', 'boom', 'Import failed: boom'],
    ['an object without a message', { code: 500 }, 'Import failed: Unknown error'],
    ['an Error subclass with an empty message', new RangeError(''), 'Import failed: Unknown error'],
  ])('always toasts when the failure value is %s', async (_label, value, expected) => {
    picked.readThrows = true;
    picked.readError = value;
    const mounted = await mountSettings();
    await clickImportCSV(mounted.host);

    await vi.waitFor(() => expect(messages()).toEqual([expected]));
    await drain();

    expect(tones()).toEqual(['error']);
    await unmount(mounted);
  });

  it('does not toast when the file picker is dismissed', async () => {
    picked.file = null;
    const mounted = await mountSettings();
    await clickImportCSV(mounted.host);
    await drain();

    expect(messages()).toEqual([]);
    expect(await itemRepo.all()).toHaveLength(0);
    await unmount(mounted);
  });
});

describe('SettingsView JSON import list validation', () => {
  it('reports skipped lists and persists only validated lists', async () => {
    picked.file = new File(['backup.json'], 'backup.json', { type: 'application/json' });
    picked.readText = JSON.stringify({
      app: 'eisenmatrix',
      version: 2,
      items: [],
      lists: [
        { id: 'bad', name: 12345, color: {}, nested: { deep: [1, 2, 3] } },
        { id: 'good', name: 'Good', kind: 'area', color: '#445566', bogus: true },
      ],
    });
    const mounted = await mountSettings();
    await clickImportJSON(mounted.host);

    await vi.waitFor(() => expect(messages()).toContain('Backup imported'));
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('Import complete'));
    await drain();

    expect(mounted.host.textContent).toContain('invalid lists 1');
    const lists = await listRepo.all();
    expect(lists.map((list) => list.id)).toEqual(['good']);
    expect(lists[0]).toMatchObject({ name: 'Good', color: '#445566', kind: 'area' });
    expect('bogus' in lists[0]).toBe(false);
    await unmount(mounted);
  });
});

describe('SettingsView JSON import list strategy', () => {
  const makeList = (id: string, name: string, kind: string, order: number, ts: number) => ({
    id,
    name,
    kind,
    color: 'accent',
    icon: 'list',
    order,
    archivedAt: null,
    createdAt: ts,
    updatedAt: ts,
  });
  const localList = {
    ...makeList('shared-list', 'Local name', 'project', 0, 1),
    kind: 'project' as const,
  };
  const backupLists = [
    { ...makeList('shared-list', 'Backup name', 'area', 9, 2), color: '#445566' },
    makeList('fresh-list', 'Fresh list', 'shopping', 1, 2),
  ];

  async function seedLocalList(): Promise<void> {
    await db.lists.clear();
    await listRepo.create({ ...localList });
  }

  function backupItem(id: string, title: string, listId: string | null) {
    return { ...createItem({ kind: 'task', title, listId }), id };
  }

  function setPayload(items: ReturnType<typeof backupItem>[]): void {
    picked.file = new File(['backup.json'], 'backup.json', { type: 'application/json' });
    picked.readText = JSON.stringify({
      app: 'eisenmatrix',
      version: 2,
      items,
      lists: backupLists,
    });
  }

  async function setStrategy(host: HTMLElement, value: string): Promise<void> {
    const select = Array.from(host.querySelectorAll('select')).find((el) =>
      Array.from(el.options).some((option) => option.value === 'overwrite'),
    );
    expect(select).toBeDefined();
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(select, value);
      select!.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  it('under skip leaves a same-id local list untouched, creates new lists, and reports lists skipped', async () => {
    await seedLocalList();
    setPayload([backupItem('in-fresh', 'In fresh', 'fresh-list')]);
    const mounted = await mountSettings();
    await drain();
    await clickImportJSON(mounted.host);

    await vi.waitFor(() => expect(messages()).toContain('Backup imported'));
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('Import complete'));
    await drain();

    const lists = await listRepo.all();
    const shared = lists.find((list) => list.id === 'shared-list');
    expect(shared).toMatchObject({ name: 'Local name', kind: 'project', order: 0 });
    expect(lists.map((list) => list.id).sort()).toEqual(['fresh-list', 'shared-list']);
    expect(mounted.host.textContent).toContain('lists skipped 1');
    expect(mounted.host.textContent).toContain('lists imported 1');
    const items = await itemRepo.all();
    expect(items).toHaveLength(1);
    expect(items[0].listId).toBe('fresh-list');
    expect(lists.map((list) => list.id)).toContain(items[0].listId);
    await unmount(mounted);
  });

  it('under overwrite replaces a same-id local list', async () => {
    await seedLocalList();
    setPayload([backupItem('in-shared', 'In shared', 'shared-list')]);
    const mounted = await mountSettings();
    await drain();
    await setStrategy(mounted.host, 'overwrite');
    await clickImportJSON(mounted.host);

    await vi.waitFor(() => expect(messages()).toContain('Backup imported'));
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('Import complete'));
    await drain();

    const lists = await listRepo.all();
    const shared = lists.find((list) => list.id === 'shared-list');
    expect(shared).toMatchObject({ name: 'Backup name', kind: 'area', order: 9 });
    expect(mounted.host.textContent).toContain('lists overwritten 1');
    expect(mounted.host.textContent).toContain('lists imported 2');
    await unmount(mounted);
  });

  it('persists lists before items so imported items resolve their listId', async () => {
    await seedLocalList();
    setPayload([backupItem('in-fresh', 'In fresh', 'fresh-list')]);
    const listCreate = vi.spyOn(listRepo, 'createMany');
    const itemCreate = vi.spyOn(itemRepo, 'createMany');
    const mounted = await mountSettings();
    await drain();
    await clickImportJSON(mounted.host);

    await vi.waitFor(() => expect(messages()).toContain('Backup imported'));
    await drain();

    expect(listCreate).toHaveBeenCalled();
    expect(itemCreate).toHaveBeenCalled();
    expect(listCreate.mock.invocationCallOrder[0]).toBeLessThan(
      itemCreate.mock.invocationCallOrder[0],
    );
    const listIds = new Set((await listRepo.all()).map((list) => list.id));
    for (const imported of await itemRepo.all()) {
      if (imported.listId) expect(listIds.has(imported.listId)).toBe(true);
    }
    await unmount(mounted);
  });

  it('under duplicate keeps the local list, creates a copy, and repoints imported items at the copy', async () => {
    await seedLocalList();
    setPayload([backupItem('in-shared', 'In shared', 'shared-list')]);
    const mounted = await mountSettings();
    await drain();
    await setStrategy(mounted.host, 'duplicate');
    await clickImportJSON(mounted.host);

    await vi.waitFor(() => expect(messages()).toContain('Backup imported'));
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('Import complete'));
    await drain();

    const lists = await listRepo.all();
    const local = lists.find((list) => list.id === 'shared-list');
    expect(local).toMatchObject({ name: 'Local name', kind: 'project', order: 0 });
    const copy = lists.find((list) => list.name === 'Backup name');
    expect(copy).toBeDefined();
    expect(copy!.id).not.toBe('shared-list');
    expect(mounted.host.textContent).toContain('lists duplicated 1');
    const items = await itemRepo.all();
    expect(items).toHaveLength(1);
    expect(items[0].listId).toBe(copy!.id);
    await unmount(mounted);
  });
});

describe('SettingsView import size and count guards', () => {
  const oversizedFile = { size: MAX_IMPORT_BYTES + 1024 * 1024, name: 'big.json' } as File;

  it('rejects an oversized JSON file before it is read and writes nothing', async () => {
    picked.file = oversizedFile;
    const mounted = await mountSettings();
    await clickImportJSON(mounted.host);

    await vi.waitFor(() =>
      expect(messages()).toEqual(['Import failed: File is 26.0 MB; the limit is 25 MB.']),
    );
    await drain();

    expect(picked.readCalls).toBe(0);
    expect(await itemRepo.all()).toHaveLength(0);
    await unmount(mounted);
  });

  it('rejects an oversized CSV file before it is read and writes nothing', async () => {
    picked.file = oversizedFile;
    const mounted = await mountSettings();
    await clickImportCSV(mounted.host);

    await vi.waitFor(() =>
      expect(messages()).toEqual(['Import failed: File is 26.0 MB; the limit is 25 MB.']),
    );
    await drain();

    expect(picked.readCalls).toBe(0);
    expect(await itemRepo.all()).toHaveLength(0);
    await unmount(mounted);
  });

  it('refuses an oversized JSON item count before creating items', async () => {
    const createMany = vi.spyOn(itemRepo, 'createMany').mockResolvedValue(undefined);
    picked.readText = JSON.stringify({
      app: 'eisenmatrix',
      version: 2,
      items: Array.from({ length: MAX_IMPORT_ITEMS + 1 }, (_, i) => ({
        id: `bulk-${i}`,
        kind: 'task',
        title: `Bulk ${i}`,
      })),
      lists: [],
    });
    const mounted = await mountSettings();
    await clickImportJSON(mounted.host);

    await vi.waitFor(() =>
      expect(messages()).toEqual([
        `Import failed: Backup contains ${MAX_IMPORT_ITEMS + 1} items; the limit is ${MAX_IMPORT_ITEMS} items.`,
      ]),
    );
    await drain();

    expect(createMany).not.toHaveBeenCalled();
    expect(await itemRepo.all()).toHaveLength(0);
    await unmount(mounted);
  }, 20_000);

  it('refuses an oversized CSV item count before creating items', async () => {
    const createMany = vi.spyOn(itemRepo, 'createMany').mockResolvedValue(undefined);
    picked.readText = [
      'id,kind,title',
      ...Array.from({ length: MAX_IMPORT_ITEMS + 1 }, (_, i) => `bulk-${i},task,Bulk ${i}`),
    ].join('\r\n');
    const mounted = await mountSettings();
    await clickImportCSV(mounted.host);

    await vi.waitFor(() =>
      expect(messages()).toEqual([
        `Import failed: CSV contains ${MAX_IMPORT_ITEMS + 1} items; the limit is ${MAX_IMPORT_ITEMS} items.`,
      ]),
    );
    await drain();

    expect(createMany).not.toHaveBeenCalled();
    expect(await itemRepo.all()).toHaveLength(0);
    await unmount(mounted);
  }, 20_000);
});

describe('SettingsView daily digest control', () => {
  it('labels the digest time input and sizes it to fit the AM/PM indicator', async () => {
    const mounted = await mountSettings();
    await drain();

    const input = mounted.host.querySelector<HTMLInputElement>('input[type="time"]');
    expect(input).not.toBeNull();
    expect(input!.getAttribute('aria-label')).toBe('Daily digest time');
    // `w-28` clipped the native AM/PM indicator; the control needs a wider box.
    expect(input!.className).not.toContain('w-28');
    expect(input!.className).toMatch(/\bw-3[2-9]\b/);

    await unmount(mounted);
  });
});

describe('SettingsView legacy migration', () => {
  function rerunButton(host: HTMLElement): HTMLButtonElement {
    const button = Array.from(host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === 'Re-run legacy import',
    );
    expect(button).toBeDefined();
    return button!;
  }

  it('shows an error toast, keeps the marker and reports no success when the migration rejects', async () => {
    await db.settings.clear();
    const marker = { version: LEGACY_MIGRATION_VERSION, completedAt: 123, count: 4 };
    await settingsRepo.set(LEGACY_MIGRATION_KEY, marker);
    migration.rejects = true;
    migration.error = new Error('database is blocked');
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      const mounted = await mountSettings();
      await drain();

      await act(async () => {
        rerunButton(mounted.host).click();
      });
      await vi.waitFor(() => expect(messages()).toEqual(['Migration failed: database is blocked']));
      await drain();

      expect(tones()).toEqual(['error']);
      expect(messages()).not.toContain('No legacy data found (or already imported)');
      expect(migration.calls).toBe(1);
      expect(await settingsRepo.get(LEGACY_MIGRATION_KEY, null)).toEqual(marker);
      expect(unhandled).toEqual([]);
      await unmount(mounted);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('keeps the existing info toast when the migration succeeds', async () => {
    await db.settings.clear();
    const mounted = await mountSettings();
    await drain();

    await act(async () => {
      rerunButton(mounted.host).click();
    });
    await vi.waitFor(() =>
      expect(messages()).toEqual(['No legacy data found (or already imported)']),
    );
    await drain();

    expect(tones()).toEqual(['info']);
    expect(migration.calls).toBe(1);
    await unmount(mounted);
  });
});

describe('SettingsView theme control', () => {
  function themeButton(host: HTMLElement, option: string): HTMLButtonElement {
    const button = Array.from(host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === option,
    );
    expect(button).toBeDefined();
    return button!;
  }

  it('exposes aria-pressed for the selected theme and updates after choosing one', async () => {
    const mounted = await mountSettings();
    await drain();

    expect(themeButton(mounted.host, 'system').getAttribute('aria-pressed')).toBe('true');
    expect(themeButton(mounted.host, 'light').getAttribute('aria-pressed')).toBe('false');
    expect(themeButton(mounted.host, 'dark').getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      themeButton(mounted.host, 'dark').click();
    });

    expect(useUiStore.getState().theme).toBe('dark');
    expect(themeButton(mounted.host, 'dark').getAttribute('aria-pressed')).toBe('true');
    expect(themeButton(mounted.host, 'system').getAttribute('aria-pressed')).toBe('false');
    expect(themeButton(mounted.host, 'light').getAttribute('aria-pressed')).toBe('false');
    await unmount(mounted);
  });
});

describe('SettingsView device notifications', () => {
  function notificationsSwitch(host: HTMLElement): HTMLButtonElement {
    const control = host.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Device notifications"]',
    );
    expect(control).not.toBeNull();
    return control!;
  }

  async function storedNotifications(): Promise<boolean> {
    return (await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS)).notificationsEnabled;
  }

  beforeEach(async () => {
    await db.settings.clear();
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'granted';
        static requestPermission = vi.fn(async () => 'granted');
      },
    );
  });

  it('explains that in-app banners are app-only and the switch is device notifications only', async () => {
    const mounted = await mountSettings();
    await drain();

    expect(mounted.host.textContent).toContain('While this app is open');
    expect(mounted.host.textContent).toContain('show as in-app banners');
    expect(mounted.host.textContent).toContain('this switch controls device');
    expect(mounted.host.textContent).not.toContain('always appear as in-app banners');
    expect(mounted.host.textContent).not.toContain('In-app banners always work');
    await unmount(mounted);
  });

  it('offers a single control: no duplicate Enable button next to the switch', async () => {
    const mounted = await mountSettings();
    await drain();

    expect(mounted.host.textContent).not.toContain('Enable');
    const buttons = Array.from(mounted.host.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(buttons).not.toContain('Enable');
    expect(notificationsSwitch(mounted.host)).not.toBeNull();
    await unmount(mounted);
  });

  it('reflects the stored setting and persists turning device notifications off', async () => {
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, notificationsEnabled: true });
    const mounted = await mountSettings();
    await drain();

    const control = notificationsSwitch(mounted.host);
    expect(control.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      control.click();
    });
    await vi.waitFor(async () => expect(await storedNotifications()).toBe(false));
    await drain();
    expect(notificationsSwitch(mounted.host).getAttribute('aria-checked')).toBe('false');
    await unmount(mounted);
  });

  it.each([
    [
      'denied',
      'Browser blocked notifications — re-allow them for this site in your browser settings',
    ],
    ['default', 'Device notifications stay off without browser permission'],
  ])(
    'asks for browser permission when turned on and stays off if it is %s',
    async (result, expected) => {
      vi.stubGlobal(
        'Notification',
        class {
          static permission = 'default';
          static requestPermission = vi.fn(async () => result);
        },
      );
      const mounted = await mountSettings();
      await drain();

      await act(async () => {
        notificationsSwitch(mounted.host).click();
      });
      await drain();

      expect(Notification.requestPermission).toHaveBeenCalledTimes(1);
      expect(await storedNotifications()).toBe(false);
      expect(messages()).toContain(expected);
      await unmount(mounted);
    },
  );

  it('enables the setting when the browser grants permission', async () => {
    const mounted = await mountSettings();
    await drain();

    await act(async () => {
      notificationsSwitch(mounted.host).click();
    });
    await drain();

    expect(await storedNotifications()).toBe(true);
    expect(notificationsSwitch(mounted.host).getAttribute('aria-checked')).toBe('true');
    expect(messages()).not.toContain('Device notifications stay off without browser permission');
    await unmount(mounted);
  });
});

describe('SettingsView reset all data', () => {
  function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
    const button = Array.from(host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === text,
    );
    expect(button).toBeDefined();
    return button!;
  }

  async function seedAll(): Promise<void> {
    await Promise.all([
      db.lists.clear(),
      db.reminderLog.clear(),
      db.reminderFailures.clear(),
      db.settings.clear(),
      db.backups.clear(),
    ]);
    await itemRepo.create(createItem({ kind: 'task', title: 'Reset me' }));
    await listRepo.create({
      id: 'reset-list',
      name: 'Reset list',
      kind: 'project',
      color: 'accent',
      icon: 'list',
      order: 0,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1,
    });
    await reminderLogRepo.record('reset-item', '2024-01-01');
    await reminderFailureRepo.record({
      itemId: 'reset-item',
      dedupeKey: '2024-01-01::r1',
      occKey: '2024-01-01',
      title: 'Reset me',
    });
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS });
    await backupRepo.add('manual', '{}', 1_000);
  }

  async function counts(): Promise<Record<string, number>> {
    return {
      items: await db.items.count(),
      lists: await db.lists.count(),
      reminderLog: await db.reminderLog.count(),
      reminderFailures: await db.reminderFailures.count(),
      settings: await db.settings.count(),
      backups: await db.backups.count(),
    };
  }

  async function confirmReset(host: HTMLElement): Promise<void> {
    await act(async () => {
      buttonByText(host, 'Reset all data').click();
    });
    await drain();
    await act(async () => {
      buttonByText(host, 'Delete everything').click();
    });
  }

  it('clears items, lists and reminder tables but keeps settings and backups', async () => {
    await seedAll();
    const mounted = await mountSettings();
    await drain();

    await confirmReset(mounted.host);

    await vi.waitFor(() => expect(messages()).toContain('All data cleared'));
    await drain();
    expect(await counts()).toEqual({
      items: 0,
      lists: 0,
      reminderLog: 0,
      reminderFailures: 0,
      settings: 1,
      backups: 1,
    });
    expect(tones()).toEqual(['info']);
    expect(mounted.host.textContent).not.toContain('Reset all data?');
    await unmount(mounted);
  });

  it('shows an error toast, keeps the dialog open and rejects nothing when reset fails', async () => {
    await seedAll();
    vi.spyOn(resetRepo, 'clearUserData').mockRejectedValue(new Error('database is closed'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      const mounted = await mountSettings();
      await drain();

      await confirmReset(mounted.host);

      await vi.waitFor(() => expect(messages()).toEqual(['Reset failed: database is closed']));
      await drain();

      expect(tones()).toEqual(['error']);
      expect(messages()).not.toContain('All data cleared');
      expect(mounted.host.textContent).toContain('Reset all data?');
      expect(await counts()).toEqual({
        items: 1,
        lists: 1,
        reminderLog: 1,
        reminderFailures: 1,
        settings: 1,
        backups: 1,
      });
      expect(unhandled).toEqual([]);
      await unmount(mounted);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('SettingsView snapshots', () => {
  const snapList = (id: string, name: string) => ({
    id,
    name,
    kind: 'project' as const,
    color: 'accent',
    icon: 'list',
    order: 0,
    archivedAt: null,
    createdAt: 1,
    updatedAt: 1,
  });
  async function seedCurrent(): Promise<void> {
    await itemRepo.replaceAll([]);
    await listRepo.replaceAll([]);
    for (const row of await backupRepo.all()) await backupRepo.remove(row.id!);
    await itemRepo.create(createItem({ kind: 'task', title: 'Current' }));
    await listRepo.create(snapList('current-list', 'Current list'));
  }
  async function clickButton(host: HTMLElement, text: string, last = false): Promise<void> {
    const found = Array.from(host.querySelectorAll('button')).filter(
      (el) => el.textContent?.trim() === text,
    );
    expect(found.length).toBeGreaterThan(0);
    await act(async () => (last ? found[found.length - 1] : found[0]).click());
    await drain();
  }

  it('shows an empty state when there are no snapshots', async () => {
    await seedCurrent();
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('No local snapshots yet');
    await unmount(mounted);
  });

  it('restores a snapshot after saving a pre-restore safety snapshot', async () => {
    await seedCurrent();
    const snapItem = createItem({ kind: 'task', title: 'Snapshot item' });
    const payload = JSON.stringify(
      buildBackup([snapItem], [snapList('snap-list', 'Snapshot list')]),
    );
    await backupRepo.add('manual', payload, 1_000);
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('1 local snapshots');
    await clickButton(mounted.host, 'Restore');
    expect(mounted.host.textContent).toContain('Replace all current data with this snapshot from');
    await clickButton(mounted.host, 'Restore', true);
    await vi.waitFor(() => expect(messages()).toContain('Snapshot restored'));
    await drain();
    expect((await itemRepo.all()).map((i) => i.title)).toEqual(['Snapshot item']);
    expect((await listRepo.all()).map((l) => l.name)).toEqual(['Snapshot list']);
    const rows = await backupRepo.all();
    expect(rows).toHaveLength(2);
    expect(rows[0].reason).toBe('pre-restore');
    const safety = JSON.parse(rows[0].payload) as { items: { title: string }[] };
    expect(safety.items.map((i) => i.title)).toEqual(['Current']);
    expect(mounted.host.textContent).toContain('2 local snapshots');
    await unmount(mounted);
  });

  it('deletes only the chosen snapshot', async () => {
    await seedCurrent();
    await backupRepo.add('manual', JSON.stringify(buildBackup([], [])), 1_000);
    await backupRepo.add('manual', JSON.stringify(buildBackup([], [])), 2_000);
    const mounted = await mountSettings();
    await drain();
    await clickButton(mounted.host, 'Delete');
    expect(mounted.host.textContent).toContain('Delete the snapshot from');
    await clickButton(mounted.host, 'Delete', true);
    await vi.waitFor(() => expect(messages()).toContain('Snapshot deleted'));
    await drain();
    const rows = await backupRepo.all();
    expect(rows).toHaveLength(1);
    expect(rows[0].createdAt).toBe(1_000);
    expect(mounted.host.textContent).toContain('1 local snapshots');
    await unmount(mounted);
  });

  it('aborts a restore with invalid items and leaves data untouched', async () => {
    await seedCurrent();
    await backupRepo.add(
      'manual',
      JSON.stringify({
        app: 'eisenmatrix',
        version: 2,
        items: [1, null],
        lists: [],
      }),
      1_000,
    );
    const mounted = await mountSettings();
    await drain();
    await clickButton(mounted.host, 'Restore');
    await clickButton(mounted.host, 'Restore', true);
    await vi.waitFor(() =>
      expect(messages().some((m) => m.startsWith('Restore failed:'))).toBe(true),
    );
    await drain();
    expect((await itemRepo.all()).map((i) => i.title)).toEqual(['Current']);
    expect((await listRepo.all()).map((l) => l.name)).toEqual(['Current list']);
    expect(await backupRepo.all()).toHaveLength(1);
    await unmount(mounted);
  });
});

describe('SettingsView snapshot pruning', () => {
  async function clearBackups(): Promise<void> {
    for (const row of await backupRepo.all()) await backupRepo.remove(row.id!);
  }

  it('prunes to the 5 newest snapshots after saving a manual snapshot', async () => {
    await clearBackups();
    for (const createdAt of [1_000, 2_000, 3_000, 4_000, 5_000]) {
      await backupRepo.add('manual', JSON.stringify(buildBackup([], [])), createdAt);
    }
    const prune = vi.spyOn(backupRepo, 'prune');
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('5 local snapshots');

    const button = Array.from(mounted.host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === 'Save snapshot',
    );
    expect(button).toBeDefined();
    await act(async () => {
      button!.click();
    });
    await vi.waitFor(() => expect(messages()).toContain('Snapshot saved on this device'));
    await drain();

    expect(prune).toHaveBeenCalledWith(5);
    const rows = await backupRepo.all();
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.createdAt)).not.toContain(1_000);
    expect(Math.max(...rows.map((r) => r.createdAt))).toBeGreaterThan(5_000);
    expect(mounted.host.textContent).toContain('5 local snapshots');
    await unmount(mounted);
  });
});

describe('SettingsView load sample data', () => {
  async function loadSample(host: HTMLElement): Promise<void> {
    const click = async (last: boolean) => {
      const found = Array.from(host.querySelectorAll('button')).filter(
        (el) => el.textContent?.trim() === 'Load sample data',
      );
      expect(found.length).toBeGreaterThan(0);
      await act(async () => (last ? found[found.length - 1] : found[0]).click());
      await drain();
    };
    await click(false);
    await click(true);
  }

  it('confirms, seeds, toasts the real count and does not duplicate on reload', async () => {
    const mounted = await mountSettings();
    await drain();
    await loadSample(mounted.host);
    await vi.waitFor(() => expect(messages().some((m) => m.startsWith('Loaded '))).toBe(true));
    await drain();
    const count = Number(/Loaded (\d+)/.exec(messages().find((m) => m.startsWith('Loaded '))!)![1]);
    expect(count).toBeGreaterThan(0);
    expect(await itemRepo.count()).toBe(count);
    await loadSample(mounted.host);
    expect(await itemRepo.count()).toBe(count);
    await unmount(mounted);
  });
});

describe('SettingsView storage warning', () => {
  const KEY = 'storagePersistence';

  async function dismissButton(host: HTMLElement): Promise<HTMLButtonElement | undefined> {
    return Array.from(host.querySelectorAll('button')).find(
      (el) => el.getAttribute('aria-label') === 'Dismiss storage warning',
    );
  }

  it('warns until dismissed, and the dismissal survives a remount', async () => {
    await settingsRepo.set(KEY, { persisted: false, dismissed: false });
    const mounted = await mountSettings();
    await drain();

    expect(mounted.host.textContent).toContain('may clear this app');
    expect(mounted.host.textContent).toContain('export a backup');

    const button = await dismissButton(mounted.host);
    expect(button).toBeDefined();
    await act(async () => {
      button!.click();
    });
    await vi.waitFor(async () =>
      expect(await settingsRepo.get(KEY, null)).toEqual({ persisted: false, dismissed: true }),
    );
    await drain();
    expect(mounted.host.textContent).not.toContain('may clear this app');
    await unmount(mounted);

    const remounted = await mountSettings();
    await drain();
    expect(remounted.host.textContent).not.toContain('may clear this app');
    await unmount(remounted);
  });

  it('does not warn when storage is persisted', async () => {
    await settingsRepo.set(KEY, { persisted: true, dismissed: false });
    const mounted = await mountSettings();
    await drain();

    expect(mounted.host.textContent).not.toContain('may clear this app');
    await unmount(mounted);
  });
});

describe('SettingsView default view control', () => {
  function defaultViewSelect(host: HTMLElement): HTMLSelectElement {
    const select = Array.from(host.querySelectorAll('select')).find((el) =>
      Array.from(el.options).some((option) => option.value === 'calendar'),
    );
    expect(select).toBeDefined();
    return select!;
  }

  beforeEach(async () => {
    await db.settings.clear();
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS });
  });

  it('lists nav destinations except Settings and persists the choice', async () => {
    const mounted = await mountSettings();
    await drain();

    const select = defaultViewSelect(mounted.host);
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      'today',
      'calendar',
      'matrix',
      'lists',
      'goals',
      'habits',
      'bills',
      'shopping',
      'notes',
    ]);
    expect(select.value).toBe('today');

    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(select, 'calendar');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await vi.waitFor(async () =>
      expect((await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS)).defaultView).toBe(
        'calendar',
      ),
    );
    await drain();

    expect(defaultViewSelect(mounted.host).value).toBe('calendar');
    await unmount(mounted);
  });
});

describe('SettingsView last backup nudge', () => {
  const DAY = 86_400_000;
  const byLabel = (host: HTMLElement, label: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  async function clickButton(host: HTMLElement, button: HTMLButtonElement): Promise<void> {
    expect(button).not.toBeNull();
    await act(async () => button.click());
    await drain();
  }
  async function stored(): Promise<AppSettings> {
    return settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS);
  }
  beforeEach(async () => {
    await db.settings.clear();
    await db.backups.clear();
  });

  it('shows no-file-backup-yet and the nudge when never exported', async () => {
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('No file backup yet');
    expect(byLabel(mounted.host, 'Export backup now')).not.toBeNull();
    expect(byLabel(mounted.host, 'Dismiss backup reminder')).not.toBeNull();
    await unmount(mounted);
  });

  it.each([
    ['Export JSON', 'json'],
    ['Export CSV', 'csv'],
    ['Export ICS', 'ics'],
  ])('%s download records lastExportAt and the header shows it', async (label, ext) => {
    const mounted = await mountSettings();
    await drain();
    const button = Array.from(mounted.host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === label,
    )!;
    const before = Date.now();
    await clickButton(mounted.host, button);
    await vi.waitFor(async () =>
      expect((await stored()).lastExportAt).toBeGreaterThanOrEqual(before),
    );
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('Last backup'));
    expect(downloads.files).toHaveLength(1);
    expect(downloads.files[0]).toContain(`.${ext}`);
    expect(byLabel(mounted.host, 'Dismiss backup reminder')).toBeNull();
    await unmount(mounted);
  });

  it('counts the newest snapshot as the last backup', async () => {
    await backupRepo.add('manual', '{}', Date.now());
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('Last backup');
    expect(mounted.host.textContent).not.toContain('No file backup yet');
    expect(byLabel(mounted.host, 'Dismiss backup reminder')).toBeNull();
    await unmount(mounted);
  });

  it('shows the hint when stale over 30 days and its Export action records a fresh export', async () => {
    const stale = Date.now() - 40 * DAY;
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, lastExportAt: stale });
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('over 30 days ago');
    await clickButton(mounted.host, byLabel(mounted.host, 'Export backup now')!);
    await vi.waitFor(async () => expect((await stored()).lastExportAt).toBeGreaterThan(stale));
    expect(byLabel(mounted.host, 'Dismiss backup reminder')).toBeNull();
    await unmount(mounted);
  });

  it('dismiss hides the hint, persists across remount, and a later backup episode re-nudges', async () => {
    const stale = Date.now() - 40 * DAY;
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, lastExportAt: stale });
    const mounted = await mountSettings();
    await drain();
    await clickButton(mounted.host, byLabel(mounted.host, 'Dismiss backup reminder')!);
    await vi.waitFor(async () =>
      expect((await stored()).backupNudgeDismissedAt).toBeGreaterThanOrEqual(stale),
    );
    expect((await stored()).backupNudgeDismissedAt).not.toBeNull();
    expect(byLabel(mounted.host, 'Dismiss backup reminder')).toBeNull();
    await unmount(mounted);

    const remounted = await mountSettings();
    await drain();
    expect(byLabel(remounted.host, 'Dismiss backup reminder')).toBeNull();
    await unmount(remounted);

    // Dismissal predates this backup episode, so the next stale backup nudges again.
    await settingsRepo.set('app', {
      ...DEFAULT_SETTINGS,
      lastExportAt: stale,
      backupNudgeDismissedAt: stale - DAY,
    });
    const again = await mountSettings();
    await drain();
    expect(byLabel(again.host, 'Dismiss backup reminder')).not.toBeNull();
    await unmount(again);
  });
});

describe('SettingsView reminders centre', () => {
  const DAY = 86_400_000;
  const at = (ms: number) => formatISODateTime(new Date(ms));
  async function seed(title: string, ms: number, status?: 'todo' | 'done') {
    const item = createItem({
      kind: 'task',
      title,
      start: at(ms),
      allDay: false,
      status,
      reminders: [{ id: `r-${title}`, offsetMinutes: 0 }],
    });
    await itemRepo.create(item);
    return item;
  }
  function button(host: HTMLElement, text: string): HTMLButtonElement {
    const found = Array.from(host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === text,
    );
    expect(found).toBeDefined();
    return found!;
  }
  async function click(host: HTMLElement, text: string): Promise<void> {
    await act(async () => button(host, text).click());
    await drain();
  }
  function stubNotification(permission: string): void {
    vi.stubGlobal(
      'Notification',
      class {
        static permission = permission;
        static requestPermission = vi.fn(async () => permission);
      },
    );
  }
  beforeEach(async () => {
    await Promise.all([db.reminderFailures.clear(), db.settings.clear(), db.reminderLog.clear()]);
    stubNotification('granted');
  });

  it('shows empty states when nothing is upcoming or missed', async () => {
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('No upcoming reminders');
    expect(mounted.host.textContent).toContain('No missed reminders');
    await unmount(mounted);
  });

  it('groups upcoming reminders by day, excludes done, and Done removes the row', async () => {
    const soonMs = Date.now() + 2 * 3_600_000;
    const laterMs = Date.now() + 3 * DAY;
    await seed('Soon task', soonMs);
    await seed('Later task', laterMs);
    await seed('Done task', Date.now() + 4 * 3_600_000, 'done');
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('Soon task');
    expect(mounted.host.textContent).toContain('Later task');
    expect(mounted.host.textContent).toContain(formatDisplayDate(new Date(laterMs)));
    expect(mounted.host.textContent).not.toContain('Done task');
    expect(button(mounted.host, 'Open')).toBeDefined();
    expect(button(mounted.host, 'Snooze')).toBeDefined();
    await click(mounted.host, 'Done');
    await vi.waitFor(() => expect(mounted.host.textContent).not.toContain('Soon task'));
    await unmount(mounted);
  });

  it('joins missed failures to items and Dismiss clears the failure row', async () => {
    const item = await seed('Missed task', Date.now() - 2 * 3_600_000);
    await reminderFailureRepo.record({
      itemId: item.id,
      dedupeKey: `${at(Date.now()).slice(0, 10)}::r-Missed task`,
      occKey: at(Date.now()).slice(0, 10),
      title: 'Missed task',
    });
    const mounted = await mountSettings();
    await drain();
    expect(mounted.host.textContent).toContain('Missed task');
    expect(button(mounted.host, 'Dismiss')).toBeDefined();
    await click(mounted.host, 'Dismiss');
    await vi.waitFor(async () => expect(await reminderFailureRepo.all()).toHaveLength(0));
    await vi.waitFor(() => expect(mounted.host.textContent).not.toContain('Missed task'));
    await unmount(mounted);
  });

  it('Snooze on a missed reminder adds an absolute reminder and clears the failure', async () => {
    const item = await seed('Snooze missed', Date.now() - 3_600_000);
    await reminderFailureRepo.record({
      itemId: item.id,
      dedupeKey: 'k1',
      occKey: at(Date.now()).slice(0, 10),
      title: 'Snooze missed',
    });
    const mounted = await mountSettings();
    await drain();
    await click(mounted.host, 'Snooze');
    await vi.waitFor(async () =>
      expect(
        (await itemRepo.get(item.id))?.reminders.some((r) => typeof r.absolute === 'number'),
      ).toBe(true),
    );
    await vi.waitFor(async () => expect(await reminderFailureRepo.all()).toHaveLength(0));
    await unmount(mounted);
  });

  it('reports blocked when sending a test reminder and permission is denied', async () => {
    stubNotification('denied');
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, notificationsEnabled: true });
    const mounted = await mountSettings();
    await drain();
    await click(mounted.host, 'Send test reminder');
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('blocked'));
    await unmount(mounted);
  });

  it('reports toast-only when device notifications are off', async () => {
    const mounted = await mountSettings();
    await drain();
    await click(mounted.host, 'Send test reminder');
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('in-app toast only'));
    await unmount(mounted);
  });
});
describe('SettingsView import preview', () => {
  const btn = (h: HTMLElement, t: string) =>
    Array.from(h.querySelectorAll('button')).find((b) => b.textContent?.trim() === t)!;
  const seed = (id: string, title: string) =>
    itemRepo.create({ ...createItem({ kind: 'task', title }), id });
  async function openPreview(h: HTMLElement) {
    await act(async () => btn(h, 'Import CSV').click());
    await vi.waitFor(() => expect(h.textContent).toContain('Preview import'));
  }
  async function setStrategy(h: HTMLElement, v: string) {
    const s = h.querySelector<HTMLSelectElement>('[role="dialog"] select')!;
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    act(() => {
      set.call(s, v);
      s.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  it('cancel writes nothing and flags possible duplicates', async () => {
    await seed('s1', 'Imported task');
    const backupsBefore = (await backupRepo.all()).length;
    const m = await mountSettings();
    await drain();
    await openPreview(m.host);
    expect(m.host.textContent).toContain('Possible duplicates: 1');
    expect(m.host.textContent).toContain('By kind: task 1');
    expect(m.host.textContent).toContain('Invalid: 0');
    await act(async () => btn(m.host, 'Cancel').click());
    await drain();
    expect((await itemRepo.all()).map((i) => i.id)).toEqual(['s1']);
    expect(await backupRepo.all()).toHaveLength(backupsBefore);
    await unmount(m);
  });
  it('strategy switch recomputes without re-picking; confirm snapshots first', async () => {
    await seed('csv-1', 'Existing');
    const m = await mountSettings();
    await drain();
    await openPreview(m.host);
    expect(m.host.textContent).toContain('Will import 0 · skip 1 · overwrite 0 · duplicate 0');
    await setStrategy(m.host, 'overwrite');
    expect(m.host.textContent).toContain('Will import 1 · skip 0 · overwrite 1 · duplicate 0');
    expect(picked.pickCalls).toBe(1);
    await act(async () => btn(m.host, 'Confirm import').click());
    await vi.waitFor(() => expect(messages()).toContain('CSV imported'));
    await drain();
    expect((await itemRepo.all()).map((i) => i.title)).toEqual(['Imported task']);
    const rows = await backupRepo.all();
    const snap = rows.find((r) => r.reason === 'pre-import')!;
    const payload = JSON.parse(snap.payload) as { items: { title: string }[] };
    expect(payload.items.map((i) => i.title)).toEqual(['Existing']);
    await unmount(m);
  });
});

describe('SettingsView quota import rollback (#49)', () => {
  const LIST_ID = 'quota-list';
  const TS = 1_700_000_000_000;

  function quotaError(): DOMException {
    const error = new DOMException('The quota has been exceeded', 'QuotaExceededError');
    Object.defineProperty(error, 'code', { value: 22 });
    return error;
  }

  function mkList(id: string, name: string, kind: List['kind'], order: number, ts: number): List {
    return {
      id,
      name,
      kind,
      color: 'accent',
      icon: 'list',
      order,
      archivedAt: null,
      createdAt: ts,
      updatedAt: ts,
    };
  }

  function seedIncoming() {
    const incomingList = mkList('quota-incoming-list', 'Incoming list', 'shopping', 1, TS + 1000);
    const incomingItem = {
      ...createItem({ kind: 'task', title: 'Imported item', listId: incomingList.id }),
      id: 'quota-incoming',
    };
    picked.file = new File(['backup.json'], 'backup.json', { type: 'application/json' });
    picked.readText = JSON.stringify({
      app: 'eisenmatrix',
      version: 2,
      items: [incomingItem],
      lists: [incomingList],
    });
  }

  async function seedFixture() {
    await db.lists.clear();
    await db.items.clear();
    await listRepo.create(mkList(LIST_ID, 'Quota fixture', 'project', 0, TS));
    const item = {
      ...createItem({ kind: 'task', title: 'Pre-existing item', listId: LIST_ID }),
      id: 'quota-existing',
    };
    await itemRepo.create(item);
    return { items: await itemRepo.all(), lists: await listRepo.all() };
  }

  it('rolls back items and lists when the item write hits quota mid-import', async () => {
    const fixture = await seedFixture();
    seedIncoming();
    vi.spyOn(itemRepo, 'createMany').mockRejectedValue(quotaError());
    const mounted = await mountSettings();
    await drain();
    await clickImportJSON(mounted.host);

    await vi.waitFor(() => expect(messages()).toContain(QUOTA_MESSAGE));
    await vi.waitFor(() => expect(mounted.host.textContent).toContain('Import rolled back'));
    await drain();

    expect(messages()).not.toContain('Backup imported');
    expect(mounted.host.textContent).toContain(
      'Import rolled back — your previous data is unchanged.',
    );
    const toasts = useUiStore.getState().toasts;
    expect(toasts.find((t) => t.message === QUOTA_MESSAGE)).toMatchObject({
      tone: 'error',
      actionLabel: 'Export backup',
    });
    expect({ items: await itemRepo.all(), lists: await listRepo.all() }).toEqual(fixture);
    const snap = (await backupRepo.all()).find((r) => r.reason === 'pre-import');
    expect(snap).toBeDefined();
    expect(parseBackup(snap!.payload).items.map((i) => i.id)).toEqual(['quota-existing']);
    await unmount(mounted);
  });

  it('keeps the pre-import snapshot restorable when the rollback write itself is refused', async () => {
    await seedFixture();
    seedIncoming();
    const quota = quotaError();
    vi.spyOn(itemRepo, 'createMany').mockRejectedValue(quota);
    for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
    const mounted = await mountSettings();
    await drain();
    vi.spyOn((await import('@/db/repository')).dataRepo, 'replaceBoth').mockRejectedValue(quota);
    await clickImportJSON(mounted.host);
    await vi.waitFor(() => expect(messages()).toContain(QUOTA_MESSAGE));
    await vi.waitFor(() =>
      expect(messages().some((m) => m.includes('could not be rolled back'))).toBe(true),
    );
    await drain();
    expect(messages()).not.toContain('Backup imported');
    const snap = (await backupRepo.all()).find((r) => r.reason === 'pre-import');
    expect(snap).toBeDefined();
    expect(parseBackup(snap!.payload).items.map((i) => i.id)).toEqual(['quota-existing']);
    expect((await itemRepo.all()).map((i) => i.id)).not.toContain('quota-incoming');
    expect((await listRepo.all()).map((l) => l.id).sort()).toEqual([
      'quota-incoming-list',
      LIST_ID,
    ]);
    await unmount(mounted);
  });

  it('quota toast Export action scrolls and focuses the settings Data section', async () => {
    const mounted = await mountSettings();
    await drain();
    const section = [...mounted.host.querySelectorAll('section')].find((el) =>
      el.textContent?.includes('Export JSON'),
    );
    expect(section).toBeDefined();
    const scroll = vi.fn();
    (section as HTMLElement & { scrollIntoView?: unknown }).scrollIntoView = scroll;
    const focus = vi.spyOn(section as HTMLElement, 'focus');
    vi.spyOn(backupRepo, 'add').mockRejectedValue(quotaError());
    const saveBtn = [...mounted.host.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === 'Save snapshot',
    );
    expect(saveBtn).toBeDefined();
    await act(async () => {
      saveBtn!.click();
    });
    await vi.waitFor(() => expect(messages()).toContain(QUOTA_MESSAGE));
    const toast = useUiStore.getState().toasts.find((t) => t.message === QUOTA_MESSAGE);
    expect(toast).toMatchObject({ tone: 'error', actionLabel: 'Export backup' });
    await act(async () => {
      await toast!.onAction!();
    });
    expect(scroll).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    await unmount(mounted);
  });
});
