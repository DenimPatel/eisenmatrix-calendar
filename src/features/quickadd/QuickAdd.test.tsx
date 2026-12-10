// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickAdd } from './QuickAdd';
import { db } from '@/db/schema';
import { itemRepo, listRepo } from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import { useUiStore } from '@/store/useUiStore';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mountQuickAdd() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<QuickAdd />);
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

const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;

async function typeQuickAdd(host: HTMLElement, text: string) {
  const input = host.querySelector('input') as HTMLInputElement;
  await act(async () => {
    inputSetter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function setQuickAddKind(host: HTMLElement, kind: string) {
  const select = host.querySelector('select') as HTMLSelectElement;
  await act(async () => {
    select.value = kind;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function clickAdd(host: HTMLElement) {
  const add = Array.from(host.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === 'Add',
  ) as HTMLButtonElement;
  await act(async () => {
    add.click();
  });
  await flushDb();
}

async function flushDb(ms = 80) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

beforeEach(async () => {
  await db.items.clear();
  await db.lists.clear();
  useUiStore.setState({ quickAddOpen: false, commandOpen: false });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

afterAll(async () => {
  await db.delete();
});

describe('QuickAdd', () => {
  it('focuses the quick add textbox on open', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(document.activeElement?.getAttribute('aria-label')).not.toBe('Close dialog');

    await mounted.unmount();
  });

  it('keeps parsed quantity when the kind is changed and changed back', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'buy milk 2L #groceries');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const select = mounted.host.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'bill';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      select.value = 'shopping';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const add = Array.from(mounted.host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Add',
    ) as HTMLButtonElement;
    await act(async () => {
      add.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    const item = items[0];
    expect(item.kind).toBe('shopping');
    if (item.kind !== 'shopping') return;
    expect(item.data.quantity).toBe(2);
    expect(item.data.unit).toBe('l');

    await mounted.unmount();
  });

  it('commits a changed kind with its own data and no shopping fields', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'buy milk 2L #groceries');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const select = mounted.host.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'bill';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const add = Array.from(mounted.host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Add',
    ) as HTMLButtonElement;
    await act(async () => {
      add.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    const item = items[0];
    expect(item.kind).toBe('bill');
    if (item.kind !== 'bill') return;
    expect(item.data).toMatchObject({ amount: 0, currency: 'USD', payee: 'Milk' });
    expect(item.data).not.toHaveProperty('quantity');
    expect(item.data).not.toHaveProperty('unit');

    await mounted.unmount();
  });

  it('closes on Escape and returns focus to the opener', async () => {
    const opener = document.createElement('button');
    opener.type = 'button';
    document.body.appendChild(opener);
    opener.focus();

    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();
    expect(document.activeElement).toBe(mounted.host.querySelector('input'));

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(useUiStore.getState().quickAddOpen).toBe(false);
    expect(document.activeElement).toBe(opener);

    await mounted.unmount();
    opener.remove();
  });

  it('tracks the Kind override in the preview chips', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'pay electricity $120 every month on the 5th !urgent');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const chips = () =>
      Array.from(mounted.host.querySelectorAll('span.inline-flex')).map(
        (chip) => chip.textContent?.trim() ?? '',
      );

    expect(chips()).toContain('USD 120');
    expect(chips()).toContain('every month on the 5');

    const select = mounted.host.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'note';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(chips()).toContain('note');
    expect(chips()).not.toContain('USD 120');
    expect(chips()).not.toContain('every month on the 5');
    expect(chips()).toContain('Urgent');

    await act(async () => {
      select.value = 'event';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(chips()).toContain('event');
    expect(chips()).not.toContain('USD 120');
    expect(chips()).toContain('every month on the 5');

    await mounted.unmount();
  });

  it('tracks the Date and Time overrides in the preview chips', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'pay electricity $120');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const chips = () =>
      Array.from(mounted.host.querySelectorAll('span.inline-flex')).map(
        (chip) => chip.textContent?.trim() ?? '',
      );
    expect(chips()).not.toContain('14:30');

    const date = mounted.host.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => {
      setValue.call(date, '2026-12-25');
      date.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(chips()).toContain('2026-12-25');

    const time = mounted.host.querySelector<HTMLInputElement>('input[type="time"]')!;
    await act(async () => {
      setValue.call(time, '14:30');
      time.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(chips()).toContain('14:30');

    await mounted.unmount();
  });

  it('drops the parsed recurrence when a bill is committed as a Note', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'pay electricity $120 every month on the 5th !urgent');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const select = mounted.host.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'note';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const chips = Array.from(mounted.host.querySelectorAll('span.inline-flex')).map(
      (chip) => chip.textContent?.trim() ?? '',
    );
    expect(chips).toEqual(['note', expect.any(String), 'Urgent']);

    const add = Array.from(mounted.host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Add',
    ) as HTMLButtonElement;
    await act(async () => {
      add.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    const item = items[0];
    expect(item.kind).toBe('note');
    expect(item.recurrence).toBeNull();
    if (item.kind !== 'note') return;
    expect(item.data).not.toHaveProperty('amount');

    await mounted.unmount();
  });

  it('keeps the parsed recurrence when a Note is committed without a kind override', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'note: pay electricity every month on the 5th');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const add = Array.from(mounted.host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Add',
    ) as HTMLButtonElement;
    await act(async () => {
      add.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('note');
    expect(items[0].recurrence?.freq).toBe('monthly');

    await mounted.unmount();
  });

  it('keeps an explicitly parsed recurrence on a Task commit', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'gym mon/wed/fri 7am');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const add = Array.from(mounted.host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Add',
    ) as HTMLButtonElement;
    await act(async () => {
      add.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('task');
    expect(items[0].recurrence?.freq).toBe('weekly');

    await mounted.unmount();
  });

  it('never narrows the time override input below the AM/PM affordance', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'buy milk');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const time = mounted.host.querySelector<HTMLInputElement>('input[type="time"]');
    expect(time).not.toBeNull();
    // Widths narrower than `w-32` clip the native `12:00 AM` value plus its clock affordance.
    const tooNarrow = [...time!.className.matchAll(/\bw-(\d+)\b/g)].some(
      (match) => Number(match[1]) < 32,
    );
    expect(tooNarrow).toBe(false);

    await mounted.unmount();
  });

  it('assigns a newly created list to the item', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    await typeQuickAdd(mounted.host, 'buy milk #groceries');
    await clickAdd(mounted.host);

    const lists = await db.lists.toArray();
    expect(lists).toHaveLength(1);
    expect(lists[0]).toMatchObject({ name: 'Groceries', kind: 'shopping' });
    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('shopping');
    expect(items[0].listId).toBe(lists[0].id);

    await mounted.unmount();
  });

  it('creates a shopping list when the kind is overridden to shopping', async () => {
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();

    await typeQuickAdd(mounted.host, 'task: milk #groceries');
    await setQuickAddKind(mounted.host, 'shopping');
    await clickAdd(mounted.host);

    const lists = await db.lists.toArray();
    expect(lists).toHaveLength(1);
    expect(lists[0].kind).toBe('shopping');
    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('shopping');
    expect(items[0].listId).toBe(lists[0].id);

    await mounted.unmount();
  });

  it('assigns an existing list without creating or re-kinding it', async () => {
    await db.lists.put({
      id: 'existing-list',
      name: 'Groceries',
      kind: 'project',
      color: 'accent',
      icon: 'list',
      order: 0,
      archivedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    useUiStore.setState({ quickAddOpen: true });
    const mounted = await mountQuickAdd();
    await flushDb();

    await typeQuickAdd(mounted.host, 'task: milk #groceries');
    await setQuickAddKind(mounted.host, 'shopping');
    await clickAdd(mounted.host);

    const lists = await db.lists.toArray();
    expect(lists).toHaveLength(1);
    expect(lists[0]).toMatchObject({ id: 'existing-list', kind: 'project' });
    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('shopping');
    expect(items[0].listId).toBe('existing-list');

    await mounted.unmount();
  });

  it('shows an error toast and keeps the dialog and input when persistence fails', async () => {
    useUiStore.setState({ quickAddOpen: true, toasts: [] });
    const mounted = await mountQuickAdd();

    await typeQuickAdd(mounted.host, 'buy milk #groceries');
    vi.spyOn(listRepo, 'create').mockRejectedValueOnce(new Error('list boom'));
    await clickAdd(mounted.host);

    expect(useUiStore.getState().toasts.some((t) => t.tone === 'error')).toBe(true);
    expect(useUiStore.getState().quickAddOpen).toBe(true);
    expect((mounted.host.querySelector('input') as HTMLInputElement).value).toBe(
      'buy milk #groceries',
    );
    expect(await db.items.count()).toBe(0);

    // The second failure source: item persistence after the list was created.
    useUiStore.setState({ toasts: [] });
    vi.spyOn(itemRepo, 'create').mockRejectedValueOnce(new Error('item boom'));
    await clickAdd(mounted.host);

    expect(useUiStore.getState().toasts.some((t) => t.tone === 'error')).toBe(true);
    expect(useUiStore.getState().quickAddOpen).toBe(true);
    expect((mounted.host.querySelector('input') as HTMLInputElement).value).toBe(
      'buy milk #groceries',
    );
    expect(await db.items.count()).toBe(0);

    await mounted.unmount();
  });

  it('Add another keeps the dialog open, clears, and refocuses the input', async () => {
    useUiStore.setState({ quickAddOpen: true, toasts: [] });
    const mounted = await mountQuickAdd();
    await typeQuickAdd(mounted.host, 'buy milk');
    const another = Array.from(mounted.host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Add another',
    ) as HTMLButtonElement;
    expect(another).toBeDefined();
    await act(async () => {
      another.click();
    });
    await flushDb();
    expect(useUiStore.getState().quickAddOpen).toBe(true);
    const input = mounted.host.querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(await db.items.count()).toBe(1);
    await mounted.unmount();
  });

  it('merges a duplicate shopping add via the shared helper', async () => {
    await db.lists.put({
      id: 'groceries-list',
      name: 'Groceries',
      kind: 'shopping',
      color: 'accent',
      icon: 'list',
      order: 0,
      archivedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await db.items.put(
      createItem({
        kind: 'shopping',
        title: 'Milk',
        listId: 'groceries-list',
        data: { quantity: 2, unit: 'l', purchased: false },
      }),
    );
    useUiStore.setState({ quickAddOpen: true, toasts: [] });
    const mounted = await mountQuickAdd();
    await flushDb();
    await typeQuickAdd(mounted.host, 'buy milk 2L #groceries');
    await clickAdd(mounted.host);
    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    if (items[0].kind !== 'shopping') throw new Error('expected shopping');
    expect(items[0].data).toMatchObject({ quantity: 4, unit: 'l' });
    expect(useUiStore.getState().toasts.some((t) => t.actionLabel === 'Undo')).toBe(true);
    await mounted.unmount();
  });
});
