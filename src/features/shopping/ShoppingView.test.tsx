// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ShoppingView } from './ShoppingView';
import { db } from '@/db/schema';
import { itemRepo, listRepo } from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import { useUiStore } from '@/store/useUiStore';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** jsdom has no layout, so `offsetParent` is always null; the focus trap filters on it. */
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return this.isConnected ? this : null;
    },
  });
});

interface Mounted {
  host: HTMLElement;
  root: Root;
}

async function mountShopping(): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<ShoppingView />);
  });
  return { host, root };
}

async function unmount({ host, root }: Mounted): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

/** Data arrives through a Dexie live query, so the first render is empty and fills in later. */
async function waitFor(check: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (check()) return;
  }
  throw new Error(message);
}

async function waitForText(host: HTMLElement, text: string): Promise<void> {
  await waitFor(() => (host.textContent ?? '').includes(text), `text "${text}" did not render`);
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === text,
  );
}

function buttonByLabel(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find(
    (button) => button.getAttribute('aria-label') === label,
  );
}

async function waitForStoredQuantity(id: string, qty: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const row = await itemRepo.get(id);
    if (row?.kind === 'shopping' && row.data.quantity === qty) return;
  }
  throw new Error(`stored quantity for ${id} did not become ${qty}`);
}

function listFilter(host: HTMLElement): HTMLSelectElement {
  const select = Array.from(host.querySelectorAll('select')).find(
    (el) => el.getAttribute('aria-label') === 'Filter by list',
  );
  expect(select).toBeDefined();
  return select as HTMLSelectElement;
}

function dialogInput(host: HTMLElement): HTMLInputElement {
  const dialog = host.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  const input = dialog!.querySelector('input');
  expect(input).not.toBeNull();
  return input as HTMLInputElement;
}

async function pressEscape(): Promise<void> {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

/** React tracks the input value, so a plain `.value =` assignment is not seen by onChange. */
async function typeInto(input: HTMLInputElement, text: string): Promise<void> {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function typeIntoField(field: HTMLTextAreaElement, text: string): Promise<void> {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submitTextarea(field: HTMLTextAreaElement): Promise<void> {
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
    );
  });
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => new Promise((r) => setTimeout(r, 5)));
    if (useUiStore.getState().toasts.length || useUiStore.getState().undoStack.length) return;
  }
}

const rowsOf = (all: Awaited<ReturnType<typeof itemRepo.all>>) =>
  all.filter((i) => i.kind === 'shopping');
const addField = (host: HTMLElement) =>
  host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Add shopping item"]')!;

beforeEach(async () => {
  await db.items.clear();
  await db.lists.clear();
  useUiStore.setState({ toasts: [], undoStack: [] });
});

afterAll(async () => {
  await db.delete();
});

describe('ShoppingView new list dialog', () => {
  it('opens the app Dialog with a labelled input instead of window.prompt', async () => {
    const promptSpy = vi.spyOn(window, 'prompt');
    const mounted = await mountShopping();

    expect(mounted.host.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => {
      buttonByText(mounted.host, 'List')!.click();
    });

    const dialog = mounted.host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const input = dialogInput(mounted.host);
    const label = dialog!.querySelector('label');
    expect(label?.textContent?.trim()).toBe('List name');
    expect(label?.getAttribute('for')).toBe(input.id);
    expect(promptSpy).not.toHaveBeenCalled();

    await unmount(mounted);
    promptSpy.mockRestore();
  });

  it('creates the list and selects it when Enter is pressed', async () => {
    const mounted = await mountShopping();
    await waitFor(() => listFilter(mounted.host).value === 'all', 'filter did not render');

    await act(async () => {
      buttonByText(mounted.host, 'List')!.click();
    });
    const input = dialogInput(mounted.host);
    await typeInto(input, 'Hardware');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await waitFor(
      () => mounted.host.querySelector('[role="dialog"]') === null,
      'dialog did not close',
    );

    const lists = await listRepo.all();
    const created = lists.find((l) => l.name === 'Hardware');
    expect(created).toBeDefined();
    expect(created!.kind).toBe('shopping');
    await waitFor(
      () => listFilter(mounted.host).value === created!.id,
      'new list was not selected',
    );

    await unmount(mounted);
  });

  it('is a no-op on Escape: no list is created and the dialog closes', async () => {
    const mounted = await mountShopping();
    await waitFor(() => listFilter(mounted.host).value === 'all', 'filter did not render');

    await act(async () => {
      buttonByText(mounted.host, 'List')!.click();
    });
    const input = dialogInput(mounted.host);
    await typeInto(input, 'Discarded');
    await pressEscape();

    expect(mounted.host.querySelector('[role="dialog"]')).toBeNull();
    expect((await listRepo.all()).some((l) => l.name === 'Discarded')).toBe(false);

    await unmount(mounted);
  });
});

describe('ShoppingView clear purchased undo', () => {
  it('offers Undo after clearing purchased items and restores them', async () => {
    await itemRepo.create(
      createItem({
        kind: 'shopping',
        title: 'Milk',
        data: { quantity: 1, purchased: true },
      }),
    );
    await itemRepo.create(
      createItem({
        kind: 'shopping',
        title: 'Bread',
        data: { quantity: 1, purchased: true },
      }),
    );
    await itemRepo.create(
      createItem({
        kind: 'shopping',
        title: 'Eggs',
        data: { quantity: 1, purchased: false },
      }),
    );

    const mounted = await mountShopping();
    await waitForText(mounted.host, 'Purchased (2)');

    await act(async () => {
      buttonByText(mounted.host, 'Clear purchased')!.click();
    });
    await waitFor(
      () => mounted.host.textContent?.includes('Milk') === false,
      'purchased items were not cleared',
    );
    expect((await itemRepo.all()).map((i) => i.title).sort()).toEqual(['Eggs']);

    const toast = useUiStore.getState().toasts.find((t) => t.actionLabel === 'Undo');
    expect(toast).toBeDefined();
    await act(async () => {
      await toast!.onAction?.();
    });

    await waitForText(mounted.host, 'Purchased (2)');
    expect((await itemRepo.all()).map((i) => i.title).sort()).toEqual(['Bread', 'Eggs', 'Milk']);

    await unmount(mounted);
  });

  it('leaves data untouched when there is nothing purchased', async () => {
    await itemRepo.create(
      createItem({
        kind: 'shopping',
        title: 'Eggs',
        data: { quantity: 1, purchased: false },
      }),
    );

    const mounted = await mountShopping();
    await waitForText(mounted.host, 'Eggs');

    // `useItems` serves a module-level cache that survives unmount, so the first
    // render of a fresh mount can still show the previous test's restored rows
    // (an unpurchased 'Eggs' plus purchased Milk/Bread) until the post-clear
    // live-query emission lands. The text wait alone passes on that stale
    // render, so wait for the derived disabled state of the fresh render.
    await waitFor(
      () => buttonByText(mounted.host, 'Clear purchased')?.disabled === true,
      'clear button did not become disabled',
    );

    const clear = buttonByText(mounted.host, 'Clear purchased');
    expect(clear?.disabled).toBe(true);
    expect(useUiStore.getState().toasts).toEqual([]);
    expect((await itemRepo.all()).map((i) => i.title).sort()).toEqual(['Eggs']);

    await unmount(mounted);
  });
});

describe('ShoppingView inline add merge', () => {
  it('parses "milk 2L", previews paste count, one Undo removes dup-merged batch', async () => {
    const mounted = await mountShopping();
    const field = addField(mounted.host);
    await typeIntoField(field, 'milk 2L');
    await submitTextarea(field);
    await waitForText(mounted.host, 'Milk');
    const single = rowsOf(await itemRepo.all())[0];
    expect(single.kind === 'shopping' && single.data).toMatchObject({ quantity: 2, unit: 'l' });
    await typeIntoField(field, 'milk 2L\nEggs\nmilk 1L #groceries');
    expect(mounted.host.textContent).toContain('3 items ready');
    expect(mounted.host.textContent).toContain('Add 3 items');
    await submitTextarea(field);
    await waitForText(mounted.host, 'Eggs');
    const rows = rowsOf(await itemRepo.all()).filter((r) => ['Milk', 'Eggs'].includes(r.title));
    expect(rows).toHaveLength(2);
    const milk = rows.find((r) => r.title === 'Milk')!;
    expect(milk.kind === 'shopping' && milk.data).toMatchObject({ quantity: 5, unit: 'l' });
    expect(milk.tags).toEqual([]);
    expect(useUiStore.getState().undoStack).toHaveLength(2);
    await act(async () => void (await useUiStore.getState().undo()));
    const after = rowsOf(await itemRepo.all()).filter((r) => ['Milk', 'Eggs'].includes(r.title));
    expect(after).toHaveLength(1);
    expect(after[0].kind === 'shopping' && after[0].data.quantity).toBe(2);
    await unmount(mounted);
  });

  it('reports a failing line and commits nothing so the batch stays fixable', async () => {
    const mounted = await mountShopping();
    const field = addField(mounted.host);
    await typeIntoField(field, 'Eggs\n2L');
    expect(mounted.host.textContent).toContain('Line 2');
    expect(mounted.host.textContent).toContain('2L');
    const add = Array.from(mounted.host.querySelectorAll('button')).find((b) =>
      b.textContent?.trim().startsWith('Add'),
    )!;
    expect(add.disabled).toBe(true);
    await submitTextarea(field);
    expect((await itemRepo.all()).filter((i) => i.kind === 'shopping')).toHaveLength(0);
    expect(useUiStore.getState().undoStack).toHaveLength(0);
    expect(useUiStore.getState().toasts.some((t) => t.tone === 'error')).toBe(true);
    expect(field.value).toBe('Eggs\n2L');
    await unmount(mounted);
  });

  it('merges a normalized duplicate inline add and shows Undo', async () => {
    await db.lists.put({
      id: 'l1',
      name: 'Groceries',
      kind: 'shopping',
      color: 'accent',
      icon: 'cart',
      order: 0,
      archivedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await itemRepo.create(
      createItem({
        kind: 'shopping',
        title: 'Milk',
        listId: 'l1',
        data: { quantity: 1, purchased: false },
      }),
    );
    const mounted = await mountShopping();
    await waitForText(mounted.host, 'Milk');
    const input = addField(mounted.host);
    await typeIntoField(input, '  milk ');
    await submitTextarea(input);
    await waitFor(
      () => (mounted.host.textContent ?? '').includes('2'),
      'merged quantity did not render',
    );
    const rows = (await itemRepo.all()).filter((i) => i.kind === 'shopping');
    expect(rows).toHaveLength(1);
    expect(rows[0].kind === 'shopping' && rows[0].data.quantity).toBe(2);
    expect(useUiStore.getState().toasts.some((t) => t.actionLabel === 'Undo')).toBe(true);
    await unmount(mounted);
  });
});

describe('ShoppingView inline quantity stepper', () => {
  async function seedShopping(title: string, quantity: number) {
    const item = createItem({
      kind: 'shopping',
      title,
      data: { quantity, unit: 'L', purchased: false },
    });
    await itemRepo.create(item);
    return item;
  }

  it('flanks qty+unit with 44px per-item labelled buttons; +/- change stored qty', async () => {
    const yogurt = await seedShopping('Yogurt', 1);
    const mounted = await mountShopping();
    await waitForText(mounted.host, 'Yogurt');
    const dec = buttonByLabel(mounted.host, 'Decrease quantity of Yogurt by 1');
    const inc = buttonByLabel(mounted.host, 'Increase quantity of Yogurt by 1');
    expect(dec).toBeDefined();
    expect(inc).toBeDefined();
    for (const btn of [dec!, inc!]) {
      expect(btn.className).toContain('h-11');
      expect(btn.className).toContain('w-11');
    }
    await act(async () => {
      inc!.click();
    });
    await waitForStoredQuantity(yogurt.id, 2);
    await act(async () => {
      dec!.click();
    });
    await waitForStoredQuantity(yogurt.id, 1);
    await unmount(mounted);
  });

  it('rapid taps accumulate from the stored row and clamp at 0', async () => {
    const cheese = await seedShopping('Cheese', 1);
    const mounted = await mountShopping();
    await waitForText(mounted.host, 'Cheese');
    const inc = buttonByLabel(mounted.host, 'Increase quantity of Cheese by 1')!;
    const dec = buttonByLabel(mounted.host, 'Decrease quantity of Cheese by 1')!;
    // Synchronous taps: both handlers fire before the stored row rerenders.
    await act(async () => {
      inc.click();
      inc.click();
    });
    await waitForStoredQuantity(cheese.id, 3);
    // Three stale-enabled taps from 1 would go negative without the clamp.
    await act(async () => {
      dec.click();
      dec.click();
      dec.click();
    });
    await waitForStoredQuantity(cheese.id, 0);
    await unmount(mounted);
  });
});

const heads = (h: HTMLElement) =>
  Array.from(h.querySelectorAll('section h2')).map((x) => x.textContent?.trim() ?? '');
const tog = (h: HTMLElement, a: string) =>
  h.querySelector<HTMLButtonElement>(`button[aria-expanded][aria-label^="Purchased in ${a} "]`)!;

describe('ShoppingView trip mode (#164)', () => {
  async function seed(title: string, aisle?: string, purchased = false, quantity = 1) {
    const item = createItem({
      kind: 'shopping',
      title,
      data: { quantity, aisle, purchased, unit: 'L' },
    });
    await itemRepo.create(item);
    return item;
  }
  it('presets first, unknown after, Uncategorised last', async () => {
    await Promise.all([
      seed('Apples', 'Produce'),
      seed('Milk', 'Dairy'),
      seed('Bleach', 'Household'),
      seed('Wrench', 'Hardware'),
      seed('Misc'),
    ]);
    const m = await mountShopping();
    await waitForText(m.host, 'Apples');
    await waitFor(() => heads(m.host).length === 5, 'sections');
    expect(heads(m.host)).toEqual(['Produce', 'Dairy', 'Household', 'Hardware', 'Uncategorised']);
    await unmount(m);
  });
  it('purchased sink collapsed; expand shows Add-again before Clear; copy keeps qty', async () => {
    const milk = await seed('Milk', 'Dairy', true, 2);
    await seed('Cheese', 'Dairy');
    const m = await mountShopping();
    await waitForText(m.host, 'Cheese');
    const t = tog(m.host, 'Dairy');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(buttonByLabel(m.host, 'Add again Milk')).toBeUndefined();
    await act(async () => {
      t.click();
    });
    const again = buttonByLabel(m.host, 'Add again Milk')!;
    const btns = Array.from(m.host.querySelectorAll('button'));
    expect(btns.indexOf(again)).toBeLessThan(
      btns.findLastIndex((b) => b.textContent?.trim() === 'Clear purchased'),
    );
    await act(async () => {
      again.click();
    });
    const rows = (await itemRepo.all()).filter((i) => i.kind === 'shopping' && i.title === 'Milk');
    expect(rows).toHaveLength(2);
    const orig = rows.find((r) => r.id === milk.id)!;
    const copy = rows.find((r) => r.id !== milk.id)!;
    expect(orig.kind === 'shopping' && orig.data.purchased).toBe(true);
    expect(copy.kind === 'shopping' && copy.data).toMatchObject({
      purchased: false,
      quantity: 2,
      unit: 'L',
    });
    await unmount(m);
  });
  it('search title+aisle, honest counts, clear restores', async () => {
    await Promise.all([
      seed('Milk', 'Dairy'),
      seed('Apples', 'Produce'),
      seed('Bread', 'Bakery', true),
    ]);
    const m = await mountShopping();
    await waitForText(m.host, 'Apples');
    await waitFor(() => (m.host.textContent ?? '').includes('1/3 purchased'), 'counts');
    await typeInto(
      m.host.querySelector<HTMLInputElement>('input[aria-label="Search shopping items"]')!,
      'dairy',
    );
    await waitFor(() => (m.host.textContent ?? '').includes('0/1 purchased · 3 total'), 'filtered');
    expect(m.host.textContent).toContain('Milk');
    expect(m.host.textContent).not.toContain('Apples');
    await typeInto(
      m.host.querySelector<HTMLInputElement>('input[aria-label="Search shopping items"]')!,
      'app',
    );
    await waitFor(() => (m.host.textContent ?? '').includes('0/1 purchased · 3 total'), 'title');
    expect(m.host.textContent).toContain('Apples');
    await act(async () => {
      buttonByLabel(m.host, 'Clear search')!.click();
    });
    await waitFor(() => (m.host.textContent ?? '').includes('1/3 purchased'), 'restored');
    expect(m.host.textContent).toContain('Purchased (1)');
    await unmount(m);
  });
});

describe('ShoppingView purchase undo toast (#174)', () => {
  it('shows Undo on purchase and unpurchase, and the toast restores the prior state', async () => {
    const milk = createItem({
      kind: 'shopping',
      title: 'Milk',
      data: { quantity: 1, purchased: false },
    });
    await itemRepo.create(milk);
    const mounted = await mountShopping();
    await waitForText(mounted.host, 'Milk');
    const box = () =>
      mounted.host.querySelector<HTMLInputElement>('input[aria-label="Mark Milk purchased"]')!;

    await act(async () => {
      box().click();
    });
    await waitFor(
      () => useUiStore.getState().toasts.some((t) => t.message === 'Purchased “Milk”'),
      'purchase toast did not appear',
    );
    const purchasedToast = useUiStore.getState().toasts.at(-1)!;
    expect(purchasedToast.actionLabel).toBe('Undo');
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    const stored = (await itemRepo.get(milk.id))!;
    expect(stored.kind === 'shopping' && stored.data.purchased).toBe(true);

    // Purchased row sinks collapsed (#164); expand the sink to unpurchase.
    await waitFor(() => tog(mounted.host, 'Uncategorised') !== undefined, 'sink');
    await act(async () => {
      tog(mounted.host, 'Uncategorised').click();
    });
    await act(async () => {
      box().click();
    });
    await waitFor(
      () => useUiStore.getState().toasts.some((t) => t.message === 'Unpurchased “Milk”'),
      'unpurchase toast did not appear',
    );
    expect(useUiStore.getState().undoStack).toHaveLength(2);
    const unpurchasedToast = useUiStore.getState().toasts.at(-1)!;
    expect(unpurchasedToast.actionLabel).toBe('Undo');

    await act(async () => {
      await unpurchasedToast.onAction?.();
    });
    const restored = (await itemRepo.get(milk.id))!;
    expect(restored.kind === 'shopping' && restored.data.purchased).toBe(true);
    await unmount(mounted);
  });
});
