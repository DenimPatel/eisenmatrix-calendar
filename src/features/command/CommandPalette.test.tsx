// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandPalette } from './CommandPalette';
import { db } from '@/db/schema';
import { settingsRepo } from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import { DEFAULT_SETTINGS, type AppSettings } from '@/types';
import { useUiStore } from '@/store/useUiStore';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mountCommandPalette() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  return {
    host,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
}

async function seed(patch: Omit<Parameters<typeof createItem>[0], 'kind'>) {
  const item = createItem({ kind: 'task', title: 'Seed', ...patch });
  await db.items.put(item);
  return item;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 40 && !(await pred()); i++) await act(async () => void (await sleep(10)));
}
const options = (host: HTMLElement) => Array.from(host.querySelectorAll('[role="option"]'));
const optionWith = (host: HTMLElement, text: string) =>
  options(host).find((el) => el.textContent?.includes(text));

const scrollCalls: { el: HTMLElement; opts: ScrollIntoViewOptions | undefined }[] = [];
const selectedIn = (host: HTMLElement, g: string) =>
  host.querySelector(`[data-group="${g}"] [aria-selected="true"]`)?.textContent;
async function setQuery(host: HTMLElement, value: string) {
  const input = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function press(host: HTMLElement, key: string, times = 1) {
  const input = host.querySelector('[role="combobox"]')!;
  for (let i = 0; i < times; i++)
    await act(
      async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })),
    );
}
const storedRecents = async () =>
  (await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS)).paletteRecents ?? [];
const waitForRecent = (itemId: string) =>
  waitFor(async () => (await storedRecents()).some((r) => r.itemId === itemId));

beforeEach(async () => {
  await db.items.clear();
  await db.settings.clear();
  scrollCalls.length = 0;
  const proto = HTMLElement.prototype as HTMLElement & {
    scrollIntoView?: (arg?: boolean | ScrollIntoViewOptions) => void;
  };
  proto.scrollIntoView = function (this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) {
    scrollCalls.push({
      el: this,
      opts: typeof arg === 'object' ? arg : undefined,
    });
  };
  useUiStore.setState({ commandOpen: false, quickAddOpen: false, helpOpen: false });
  useUiStore.getState().closeEditor();
});

afterEach(() => {
  document.body.innerHTML = '';
});

afterAll(async () => {
  await db.delete();
});

describe('CommandPalette', () => {
  it('focuses the search combobox on open', async () => {
    useUiStore.setState({ commandOpen: true });
    const mounted = await mountCommandPalette();

    const combobox = mounted.host.querySelector('[role="combobox"]');
    expect(combobox).not.toBeNull();
    expect(document.activeElement).toBe(combobox);

    await mounted.unmount();
  });

  it('returns focus to the opener when it closes', async () => {
    const opener = document.createElement('button');
    opener.type = 'button';
    document.body.appendChild(opener);
    opener.focus();

    useUiStore.setState({ commandOpen: true });
    const mounted = await mountCommandPalette();
    expect(document.activeElement).toBe(mounted.host.querySelector('[role="combobox"]'));

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(useUiStore.getState().commandOpen).toBe(false);
    expect(document.activeElement).toBe(opener);

    await mounted.unmount();
    opener.remove();
  });

  it('opens the help dialog from the Help command', async () => {
    useUiStore.setState({ commandOpen: true });
    const mounted = await mountCommandPalette();

    const help = Array.from(mounted.host.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes('Help & syntax'),
    );
    expect(help).not.toBeUndefined();

    await act(async () => {
      (help as HTMLElement).click();
    });

    expect(useUiStore.getState().helpOpen).toBe(true);
    expect(useUiStore.getState().commandOpen).toBe(false);

    await mounted.unmount();
  });

  it('multi-token search covers notes/tags/kind/status, rows show metadata', async () => {
    await seed({
      title: 'Quarterly',
      notes: 'banana',
      tags: ['work'],
      status: 'doing',
      start: '2026-12-01',
    });
    await seed({ title: 'Other thing' });
    useUiStore.setState({ commandOpen: true });
    const m = await mountCommandPalette();
    await setQuery(m.host, 'banana'); // notes-only token
    await waitFor(() => optionWith(m.host, 'Quarterly') !== undefined);
    await setQuery(m.host, 'quarterly banana #work doing task');
    await waitFor(() => optionWith(m.host, 'Quarterly') !== undefined);
    expect(optionWith(m.host, 'Quarterly')?.textContent).toMatch(/2026-12-01.*In Progress.*#work/);
    expect(optionWith(m.host, 'Other thing')).toBeUndefined();
    await m.unmount();
  });

  it('groups, recents on empty query, arrows across groups, Enter opens', async () => {
    const a = await seed({ title: 'Alpha' });
    const b = await seed({ title: 'Beta' });
    const c = await seed({ title: 'Gamma' });
    await settingsRepo.set('app', {
      ...DEFAULT_SETTINGS,
      paletteRecents: [
        { itemId: a.id, at: 2 },
        { itemId: 'stale-id', at: 3 },
        { itemId: b.id, at: 1 },
        { at: 9 } as never,
      ],
    });
    useUiStore.setState({ commandOpen: true });
    const m = await mountCommandPalette();
    const group = (g: string) => m.host.querySelector(`[data-group="${g}"]`);
    await waitFor(() => group('Recent')?.textContent?.includes('Alpha') ?? false);
    for (const g of ['Views', 'Actions', 'Recent', 'Items']) expect(group(g)).not.toBeNull();
    expect(group('Recent')!.querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(group('Recent')!.textContent).toContain('Beta');
    expect(options(m.host).filter((el) => el.textContent?.includes('Alpha'))).toHaveLength(1);
    expect(group('Items')?.textContent).toContain('Gamma');
    await press(m.host, 'ArrowDown', 21);
    expect(selectedIn(m.host, 'Recent')).toContain('Alpha');
    await press(m.host, 'ArrowDown', 2);
    expect(selectedIn(m.host, 'Items')).toContain('Gamma');
    await press(m.host, 'Enter');
    await waitForRecent(c.id);
    expect(useUiStore.getState().editor.item?.id).toBe(c.id);
    expect(useUiStore.getState().commandOpen).toBe(false);
    await m.unmount();
  });

  it('records last-opened items via openEditor, capped at 5 newest-first', async () => {
    const items = [];
    for (let i = 0; i < 6; i++) items.push(await seed({ title: `Rec ${i}` }));
    for (const item of items) {
      await act(async () => useUiStore.getState().openEditor(item));
      await waitForRecent(item.id);
    }
    const recents = await storedRecents();
    expect(recents).toHaveLength(5);
    expect(recents.map((r) => r.itemId)).toEqual(
      items
        .slice(1)
        .reverse()
        .map((i) => i.id),
    );
  });

  it('finds item #205 by token search and opens it with Enter', async () => {
    const seeded = [];
    for (let i = 1; i <= 205; i++) {
      seeded.push(
        await seed({
          title: `Bulk ${i}`,
          notes: i === 205 ? 'needle205 banana' : `bulk ${i}`,
          tags: i === 205 ? ['needle205'] : [],
        }),
      );
    }
    const target = seeded[204];
    // Ungrouped empty query renders at most 40 rows, so #205 can only be
    // reached via filtered search — exactly the path the slice(0,200) cap broke.
    useUiStore.setState({ commandOpen: true });
    const m = await mountCommandPalette();
    await setQuery(m.host, 'needle205');
    await waitFor(() => optionWith(m.host, 'Bulk 205') !== undefined);
    expect(optionWith(m.host, 'Bulk 205')).toBeDefined();
    await press(m.host, 'Enter');
    await waitForRecent(target.id);
    expect(useUiStore.getState().editor.item?.id).toBe(target.id);
    expect(useUiStore.getState().commandOpen).toBe(false);
    await m.unmount();
  });

  it('resolves recents for items beyond the old 200 cap', async () => {
    const seeded = [];
    for (let i = 1; i <= 205; i++) seeded.push(await seed({ title: `Bulk ${i}` }));
    const target = seeded[204];
    await settingsRepo.set('app', {
      ...DEFAULT_SETTINGS,
      paletteRecents: [{ itemId: target.id, at: 1 }],
    });
    useUiStore.setState({ commandOpen: true });
    const m = await mountCommandPalette();
    await waitFor(
      () =>
        m.host.querySelector('[data-group="Recent"]')?.textContent?.includes('Bulk 205') ?? false,
    );
    expect(m.host.querySelector('[data-group="Recent"]')?.textContent).toContain('Bulk 205');
    await m.unmount();
  });

  it('scrolls the active row into view on ArrowDown and clears scroll on typing', async () => {
    await seed({ title: 'ScrollAlpha' });
    await seed({ title: 'ScrollBeta' });
    useUiStore.setState({ commandOpen: true });
    const m = await mountCommandPalette();
    await waitFor(() => optionWith(m.host, 'ScrollAlpha') !== undefined);

    scrollCalls.length = 0;
    await press(m.host, 'ArrowDown', 3);
    await act(async () => void (await sleep(10)));
    expect(scrollCalls.length).toBeGreaterThan(0);
    const last = scrollCalls[scrollCalls.length - 1];
    expect(last.el.getAttribute('aria-selected')).toBe('true');
    expect(last.opts).toMatchObject({ block: 'nearest' });
    expect(last.opts?.behavior).not.toBe('smooth');

    // Typing resets to the first row and re-scrolls to it.
    scrollCalls.length = 0;
    await setQuery(m.host, 'ScrollBeta');
    await waitFor(() => optionWith(m.host, 'ScrollBeta') !== undefined);
    await act(async () => void (await sleep(10)));
    expect(scrollCalls.length).toBeGreaterThan(0);
    const afterType = scrollCalls[scrollCalls.length - 1];
    expect(afterType.el.textContent).toContain('ScrollBeta');
    expect(afterType.el.getAttribute('aria-selected')).toBe('true');
    await m.unmount();
  });
});
