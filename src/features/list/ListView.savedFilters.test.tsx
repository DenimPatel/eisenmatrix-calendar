// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ListView } from './ListView';
import { db } from '@/db/schema';
import { settingsRepo } from '@/db/repository';
import {
  cloneFilters,
  normalizeFilters,
  normalizeSavedFilters,
  upsertSavedFilter,
} from '@/domain/filters';
import { DEFAULT_FILTERS, useUiStore, type Filters } from '@/store/useUiStore';
import { DEFAULT_SETTINGS, type AppSettings, type SavedFilterView } from '@/types';

const VIEW: Filters = {
  search: 'bill',
  kinds: ['bill', 'task'],
  statuses: ['todo', 'doing'],
  priorities: ['high'],
  listId: null,
  tags: ['work'],
  datePreset: 'week',
};
const readViews = async () =>
  normalizeSavedFilters(
    (await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS)).savedFilters,
  );
const persist = (views: unknown) =>
  settingsRepo.merge<AppSettings>(
    'app',
    { savedFilters: views as SavedFilterView[] },
    DEFAULT_SETTINGS,
  );
beforeEach(async () => {
  await db.settings.clear();
  useUiStore.setState({ filters: { ...DEFAULT_FILTERS } });
});
afterAll(async () => {
  await db.delete();
});

describe('normalizeSavedFilters', () => {
  it.each([undefined, null, 'views', {}])('falls back to [] for %j', (blob) => {
    expect(normalizeSavedFilters(blob)).toEqual([]);
  });
  it('drops bad entries, filters unknown enum values, and keeps the valid subset', () => {
    const views = normalizeSavedFilters([
      null,
      'junk',
      { id: '', name: 'No id', filters: {} },
      { id: 'x1', name: '   ', filters: {} },
      {
        id: 'x2',
        name: 'Kept',
        filters: {
          kinds: ['bill', 'bogus', 7],
          statuses: ['todo'],
          priorities: ['high', 'nope'],
          tags: ['a', 1, 'a'],
          datePreset: 'week',
          listId: 9,
          search: 3,
        },
      },
      { id: 'x2', name: 'Dupe id', filters: {} },
      { id: 'x3', name: 'Kept', filters: {} },
      { id: 'x4', name: 'Bad preset', filters: { datePreset: 'month' } },
    ]);
    expect(views).toHaveLength(2);
    expect(views[0]).toEqual({
      id: 'x2',
      name: 'Kept',
      filters: {
        ...DEFAULT_FILTERS,
        kinds: ['bill'],
        statuses: ['todo'],
        priorities: ['high'],
        tags: ['a'],
        datePreset: 'week',
      },
    });
    expect(views[1].filters.datePreset).toBeNull();
  });
  it.each([null, [], 'x'])('normalizeFilters coerces %j to defaults without throwing', (blob) => {
    expect(normalizeFilters(blob)).toEqual(DEFAULT_FILTERS);
  });
});

describe('saved filter views — persistence and upsert', () => {
  it('save → reload restores the exact filters', async () => {
    await persist(upsertSavedFilter([], 'Overdue work bills, this week', VIEW));
    const reloaded = await readViews();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].name).toBe('Overdue work bills, this week');
    expect(reloaded[0].filters).toEqual(VIEW);
  });
  it('duplicate name overwrites in place, keeping the same id and a single entry', async () => {
    const first = upsertSavedFilter([], 'Week', VIEW);
    const second = upsertSavedFilter(first, 'Week', {
      ...VIEW,
      datePreset: 'today',
      tags: ['later'],
    });
    expect(second).toHaveLength(1);
    expect(second[0].id).toBe(first[0].id);
    expect(second[0].filters.datePreset).toBe('today');
    await persist(second);
    expect(await readViews()).toHaveLength(1);
  });
  it('empty/whitespace name is a no-op and writes nothing', async () => {
    expect(upsertSavedFilter([], '   ', VIEW)).toEqual([]);
    await persist(upsertSavedFilter([], '   ', VIEW));
    expect(await readViews()).toEqual([]);
  });
  it('apply replaces active filters exactly and isolates refs from the saved view', () => {
    const saved = upsertSavedFilter([], 'Week', VIEW)[0];
    useUiStore.getState().applyFilters(cloneFilters(saved.filters));
    const active = useUiStore.getState().filters;
    expect(active).toEqual(VIEW);
    expect(active.kinds).not.toBe(saved.filters.kinds);
    active.kinds.push('note');
    active.tags.push('x'); // mutating active must not corrupt the saved view
    expect(saved.filters.kinds).toEqual(['bill', 'task']);
    expect(saved.filters.tags).toEqual(['work']);
  });
  it('delete removes only that view and leaves active filters untouched', async () => {
    const views = [
      ...upsertSavedFilter([], 'A', VIEW),
      ...upsertSavedFilter([], 'B', { ...VIEW, kinds: ['note'] }),
    ];
    await persist(views);
    useUiStore.setState({ filters: cloneFilters(VIEW) });
    const before = useUiStore.getState().filters;
    await persist(views.filter((v) => v.name !== 'A'));
    expect((await readViews()).map((v) => v.name)).toEqual(['B']);
    expect(useUiStore.getState().filters).toEqual(before);
  });
});

describe('ListView saved-views bar', () => {
  const click = async (fn: () => void) => act(async () => fn());
  async function mount() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<ListView />));
    return {
      host,
      unmount: async () => {
        await click(() => root.unmount());
        host.remove();
      },
    };
  }
  async function poll(check: () => boolean | Promise<boolean>, message: string) {
    for (let i = 0; i < 300; i++) {
      if (await check()) return;
      await click(async () => {
        await new Promise((r) => setTimeout(r, 5));
      });
    }
    throw new Error(message);
  }
  const btns = (host: HTMLElement) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
  const byLabel = (host: HTMLElement, label: string) =>
    btns(host).find((b) => b.getAttribute('aria-label') === label);
  const byText = (host: HTMLElement, text: string) =>
    btns(host).find((b) => b.textContent?.trim() === text);
  async function typeName(host: HTMLElement, name: string) {
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Saved view name"]');
    expect(input).not.toBeNull();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await click(() => {
      set.call(input, name);
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  const clickSave = async (host: HTMLElement) => click(() => byText(host, 'Save current')!.click());
  const clickView = async (host: HTMLElement, name: string, kind: 'Apply' | 'Delete') =>
    click(() => byLabel(host, `${kind} saved view ${name}`)!.click());
  const waitChip = async (host: HTMLElement, name: string, present: boolean) =>
    poll(
      () => (byLabel(host, `Apply saved view ${name}`) !== undefined) === present,
      present ? 'saved view chip did not render' : 'saved view chip did not disappear',
    );

  it('save → apply restores exact filters after reload re-read; delete leaves active untouched', async () => {
    await persist([]);
    useUiStore.setState({ filters: cloneFilters(VIEW) });
    const m = await mount();
    await typeName(m.host, 'Overdue work bills, this week');
    await clickSave(m.host);
    await waitChip(m.host, 'Overdue work bills, this week', true);
    expect((await readViews())[0].filters).toEqual(VIEW);
    useUiStore.setState({ filters: { ...DEFAULT_FILTERS } });
    const reloaded = (await readViews())[0];
    await clickView(m.host, 'Overdue work bills, this week', 'Apply');
    expect(useUiStore.getState().filters).toEqual(reloaded.filters);
    await clickView(m.host, 'Overdue work bills, this week', 'Delete');
    await waitChip(m.host, 'Overdue work bills, this week', false);
    expect(await readViews()).toEqual([]);
    expect(useUiStore.getState().filters).toEqual(VIEW);
    await m.unmount();
  });

  it('blocks empty-name save (disabled button, no write) and overwrite reuses one entry', async () => {
    useUiStore.setState({ filters: cloneFilters(VIEW) });
    const m = await mount();
    const saveBtn = () => byText(m.host, 'Save current')!;
    expect(saveBtn().disabled).toBe(true);
    await typeName(m.host, '   ');
    expect(saveBtn().disabled).toBe(true);
    await clickSave(m.host);
    expect(await readViews()).toEqual([]);
    await typeName(m.host, 'Dup');
    await clickSave(m.host);
    await waitChip(m.host, 'Dup', true);
    const firstId = (await readViews())[0].id;
    useUiStore.setState({ filters: { ...VIEW, datePreset: 'today' } });
    await typeName(m.host, 'Dup');
    await clickSave(m.host);
    await poll(
      async () => (await readViews())[0]?.filters.datePreset === 'today',
      'persisted saved view did not update',
    );
    const stored = await readViews();
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(firstId);
    await m.unmount();
  });

  it('renders gracefully with a malformed persisted savedFilters blob', async () => {
    await settingsRepo.set('app', {
      ...DEFAULT_SETTINGS,
      savedFilters: [
        { id: 'ok', name: 'Good', filters: { kinds: ['task'], statuses: ['bogus'] } },
        { bad: true },
        null,
      ],
    });
    const m = await mount();
    await waitChip(m.host, 'Good', true);
    await clickView(m.host, 'Good', 'Apply');
    expect(useUiStore.getState().filters.kinds).toEqual(['task']);
    expect(useUiStore.getState().filters.statuses).toEqual([]);
    await m.unmount();
  });
});
