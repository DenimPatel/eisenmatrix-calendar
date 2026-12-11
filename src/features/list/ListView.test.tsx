// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ListView } from './ListView';
import { db } from '@/db/schema';
import { itemRepo, listRepo } from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import { DEFAULT_FILTERS, useUiStore, type Filters } from '@/store/useUiStore';

interface Mounted {
  host: HTMLElement;
  root: Root;
}

async function mountList(): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<ListView />);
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

async function waitForRow(host: HTMLElement, text: string): Promise<void> {
  await waitFor(
    () => bodyRows(host).some((row) => row.textContent?.includes(text)),
    `row containing "${text}" did not render`,
  );
}

async function waitForText(host: HTMLElement, text: string): Promise<void> {
  await waitFor(() => (host.textContent ?? '').includes(text), `text "${text}" did not render`);
}

function columnHeader(host: HTMLElement, label: string): HTMLElement {
  const header = Array.from(host.querySelectorAll<HTMLElement>('[role="columnheader"]')).find(
    (el) => el.textContent?.trim() === label,
  );
  expect(header).toBeDefined();
  expect(header!.closest('[role="table"]')).not.toBeNull();
  expect(header!.closest('[role="row"]')).not.toBeNull();
  return header!;
}

function sortState(host: HTMLElement, label: string): string | null {
  return columnHeader(host, label).getAttribute('aria-sort');
}

function sortButton(host: HTMLElement, label: string): HTMLButtonElement {
  const button = columnHeader(host, label).querySelector('button');
  expect(button).not.toBeNull();
  return button as HTMLButtonElement;
}

beforeEach(async () => {
  await db.items.clear();
  await db.lists.clear();
  useUiStore.setState({
    toasts: [],
    undoStack: [],
    filters: { ...DEFAULT_FILTERS },
    editor: { open: false, item: null, occurrenceKey: null, splitMode: 'all' },
  });
});

afterAll(async () => {
  await db.delete();
});

describe('ListView sortable headers', () => {
  it('marks the active columnheader ascending or descending and the others non-sort', async () => {
    const mounted = await mountList();

    expect(sortState(mounted.host, 'Date')).toBe('ascending');
    expect(sortState(mounted.host, 'Item')).toBe('none');
    expect(sortState(mounted.host, 'Priority')).toBe('none');
    expect(sortState(mounted.host, 'List')).toBeNull();

    await act(async () => {
      sortButton(mounted.host, 'Item').click();
    });

    expect(sortState(mounted.host, 'Item')).toBe('ascending');
    expect(sortState(mounted.host, 'Date')).toBe('none');

    await act(async () => {
      sortButton(mounted.host, 'Item').click();
    });

    expect(sortState(mounted.host, 'Item')).toBe('descending');

    await act(async () => {
      sortButton(mounted.host, 'Date').click();
    });

    expect(sortState(mounted.host, 'Date')).toBe('ascending');
    expect(sortState(mounted.host, 'Item')).toBe('none');
    expect(sortState(mounted.host, 'List')).toBeNull();
    await unmount(mounted);
  });
});

describe('ListView heading', () => {
  it('renders exactly one level-1 heading named Lists', async () => {
    const mounted = await mountList();

    const headings = Array.from(mounted.host.querySelectorAll('h1'));
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent?.trim()).toBe('Lists');
    expect(Array.from(headings[0].classList)).toEqual(
      expect.arrayContaining(['text-2xl', 'font-bold', 'text-fg']),
    );
    expect(mounted.host.querySelector('[role="table"]')?.getAttribute('aria-label')).toBe('Items');
    expect(mounted.host.querySelector('input[aria-label="Search items"]')).not.toBeNull();

    await unmount(mounted);
  });
});

function gridTokens(el: Element): string[] {
  const tokens = Array.from(el.classList)
    .map((c) => c.match(/^((?:[a-z-]+:)*)grid-cols-\[(.+)\]$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => `${m[1]}${m[2]}`);
  expect(tokens.length, `expected responsive grid-cols tokens on ${el.className}`).toBeGreaterThan(
    0,
  );
  return tokens;
}

function bodyRows(host: HTMLElement): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>('[role="row"]')).filter((row) =>
    row.querySelector('[role="cell"]'),
  );
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === text,
  );
}

describe('ListView status/date columns', () => {
  it('gives the status pill and the date their own matching tracks', async () => {
    await itemRepo.create(
      createItem({ kind: 'task', title: 'Ship the release', status: 'doing', start: '2026-10-18' }),
    );

    const mounted = await mountList();
    await waitForRow(mounted.host, 'Ship the release');
    const header = mounted.host.querySelector<HTMLElement>('[role="rowgroup"] [role="row"]')!;
    const rows = bodyRows(mounted.host);
    expect(rows.length).toBeGreaterThan(0);

    const headers = Array.from(header.querySelectorAll('[role="columnheader"]'));
    expect(headers.map((h) => h.textContent?.trim())).toEqual([
      '',
      'Item',
      'List',
      'Priority',
      'Status',
      'Date',
    ]);

    const cells = Array.from(rows[0].querySelectorAll<HTMLElement>('[role="cell"]'));
    expect(cells).toHaveLength(headers.length);
    expect(gridTokens(header)).toEqual(gridTokens(rows[0]));

    const statusCell = cells.find((c) => c.textContent?.includes('In Progress'));
    const dateCell = cells.find((c) => c.textContent?.includes('2026-10-18'));
    expect(statusCell).toBeDefined();
    expect(dateCell).toBeDefined();
    expect(statusCell).not.toBe(dateCell);
    expect(statusCell!.querySelector('span')?.className).toContain('whitespace-nowrap');
    expect(dateCell!.className).toContain('whitespace-nowrap');

    await unmount(mounted);
  });
});

describe('ListView empty states', () => {
  it('offers a create-first-item CTA on a zero-data first run', async () => {
    const mounted = await mountList();
    await waitForText(mounted.host, 'No items yet');

    expect(mounted.host.textContent).not.toContain('No items match');
    expect(mounted.host.textContent).not.toContain('Reset filters');

    const addButton = buttonByText(mounted.host, 'Add item');
    expect(addButton).toBeDefined();
    await act(async () => {
      addButton!.click();
    });

    const { editor } = useUiStore.getState();
    expect(editor.open).toBe(true);
    expect(editor.item?.kind).toBe('task');

    await unmount(mounted);
  });

  it('shows the reset-filters state only when a filter is active', async () => {
    await itemRepo.create(
      createItem({ kind: 'task', title: 'Ship the release', start: '2026-10-18' }),
    );
    useUiStore.setState({
      filters: { ...DEFAULT_FILTERS, search: 'zzz-no-match' },
    });

    const mounted = await mountList();
    await waitForText(mounted.host, 'No items match');

    expect(mounted.host.textContent).not.toContain('No items yet');

    const resetButton = buttonByText(mounted.host, 'Reset filters');
    expect(resetButton).toBeDefined();
    await act(async () => {
      resetButton!.click();
    });

    expect(useUiStore.getState().filters.search).toBe('');
    await waitForRow(mounted.host, 'Ship the release');

    await unmount(mounted);
  });
});

describe('ListView bulk delete undo', () => {
  it('offers Undo after deleting the selection and restores it', async () => {
    await itemRepo.create(
      createItem({ kind: 'task', title: 'Ship the release', start: '2026-10-18' }),
    );
    await itemRepo.create(createItem({ kind: 'task', title: 'Write the notes' }));

    const mounted = await mountList();
    await waitForRow(mounted.host, 'Ship the release');
    await waitForRow(mounted.host, 'Write the notes');

    const select = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="Select Ship the release"]',
    );
    expect(select).not.toBeNull();
    await act(async () => {
      select!.click();
    });

    const deleteButton = buttonByText(mounted.host, 'Delete');
    expect(deleteButton).toBeDefined();
    await act(async () => {
      deleteButton!.click();
    });

    await waitFor(
      () => bodyRows(mounted.host).every((row) => !row.textContent?.includes('Ship the release')),
      'deleted row did not disappear',
    );
    expect((await itemRepo.all()).map((i) => i.title)).toEqual(['Write the notes']);

    const toast = useUiStore.getState().toasts.find((t) => t.actionLabel === 'Undo');
    expect(toast).toBeDefined();
    await act(async () => {
      await toast!.onAction?.();
    });

    await waitForRow(mounted.host, 'Ship the release');
    expect((await itemRepo.all()).map((i) => i.title).sort()).toEqual([
      'Ship the release',
      'Write the notes',
    ]);

    await unmount(mounted);
  });
});

describe('ListView restore archived items', () => {
  async function setArchivedFilter(host: HTMLElement): Promise<void> {
    const label = Array.from(host.querySelectorAll('label')).find(
      (el) => el.textContent?.trim() === 'Archived',
    );
    const box = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(box).not.toBeNull();
    await act(async () => {
      box!.click();
    });
  }

  async function selectRow(host: HTMLElement, title: string): Promise<void> {
    const box = host.querySelector<HTMLInputElement>(`input[aria-label="Select ${title}"]`);
    expect(box).not.toBeNull();
    await act(async () => {
      box!.click();
    });
  }

  async function seedArchived(title: string): Promise<void> {
    const item = createItem({ kind: 'task', title, status: 'doing', listId: 'list-1' });
    await itemRepo.create({ ...item, archivedAt: Date.now() });
  }

  it('restores a single archived item back to the main list, preserving list and status', async () => {
    await seedArchived('Old task');

    const mounted = await mountList();
    await setArchivedFilter(mounted.host);
    await waitForRow(mounted.host, 'Old task');
    await selectRow(mounted.host, 'Old task');

    const restoreButton = buttonByText(mounted.host, 'Restore');
    expect(restoreButton).toBeDefined();
    await act(async () => {
      restoreButton!.click();
    });

    await waitFor(
      () => !bodyRows(mounted.host).some((row) => row.textContent?.includes('Old task')),
      'restored row did not leave the archived list',
    );
    const stored = (await itemRepo.all()).find((i) => i.title === 'Old task');
    expect(stored).toBeDefined();
    expect(stored!.archivedAt).toBeNull();
    expect(stored!.listId).toBe('list-1');
    expect(stored!.status).toBe('doing');

    await setArchivedFilter(mounted.host);
    await waitForRow(mounted.host, 'Old task');

    await unmount(mounted);
  });

  it('offers Restore instead of Archive in archived mode and restores a multi-selection', async () => {
    await seedArchived('Archived one');
    await seedArchived('Archived two');
    await itemRepo.create(createItem({ kind: 'task', title: 'Active task' }));

    const mounted = await mountList();
    await setArchivedFilter(mounted.host);
    await waitForRow(mounted.host, 'Archived one');
    await waitForRow(mounted.host, 'Archived two');
    await selectRow(mounted.host, 'Archived one');
    await selectRow(mounted.host, 'Archived two');

    expect(buttonByText(mounted.host, 'Restore')).toBeDefined();
    expect(buttonByText(mounted.host, 'Archive')).toBeUndefined();
    expect(buttonByText(mounted.host, 'Delete')).toBeDefined();

    await act(async () => {
      buttonByText(mounted.host, 'Restore')!.click();
    });

    await waitFor(
      () => !mounted.host.textContent?.includes('2 selected'),
      'selection was not cleared after bulk restore',
    );
    const stored = await itemRepo.all();
    expect(stored.find((i) => i.title === 'Archived one')?.archivedAt).toBeNull();
    expect(stored.find((i) => i.title === 'Archived two')?.archivedAt).toBeNull();
    expect(stored.find((i) => i.title === 'Active task')?.archivedAt).toBeNull();

    await unmount(mounted);
  });

  it('still restores an item when the original archive is undone', async () => {
    await itemRepo.create(createItem({ kind: 'task', title: 'Undo archive me' }));

    const mounted = await mountList();
    await waitForRow(mounted.host, 'Undo archive me');
    await selectRow(mounted.host, 'Undo archive me');
    await act(async () => {
      buttonByText(mounted.host, 'Archive')!.click();
    });

    await waitFor(
      () => !bodyRows(mounted.host).some((row) => row.textContent?.includes('Undo archive me')),
      'archived row did not disappear',
    );
    expect((await itemRepo.all())[0].archivedAt).not.toBeNull();

    await act(async () => {
      await useUiStore.getState().undo();
    });

    await waitForRow(mounted.host, 'Undo archive me');
    expect((await itemRepo.all())[0].archivedAt).toBeNull();

    await unmount(mounted);
  });

  it('still offers Delete for archived items', async () => {
    await seedArchived('Delete me later');

    const mounted = await mountList();
    await setArchivedFilter(mounted.host);
    await waitForRow(mounted.host, 'Delete me later');
    await selectRow(mounted.host, 'Delete me later');

    const deleteButton = buttonByText(mounted.host, 'Delete');
    expect(deleteButton).toBeDefined();
    await act(async () => {
      deleteButton!.click();
    });

    await waitFor(
      () => !bodyRows(mounted.host).some((row) => row.textContent?.includes('Delete me later')),
      'deleted archived row did not disappear',
    );
    expect(await itemRepo.all()).toHaveLength(0);

    await unmount(mounted);
  });
});

describe('ListView bulk actions: grouped undo and hidden selections', () => {
  async function selectRow(host: HTMLElement, title: string): Promise<void> {
    const box = host.querySelector<HTMLInputElement>(`input[aria-label="Select ${title}"]`);
    expect(box).not.toBeNull();
    await act(async () => {
      box!.click();
    });
  }

  it('bulk-completing 3 visible items pushes one undo entry and one toast', async () => {
    for (const title of ['Alpha task', 'Beta task', 'Gamma task']) {
      await itemRepo.create(createItem({ kind: 'task', title }));
    }
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Alpha task');
    const selectAll = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="Select all"]',
    );
    await act(async () => {
      selectAll!.click();
    });
    await waitForText(mounted.host, '3 selected');

    await act(async () => {
      buttonByText(mounted.host, 'Complete')!.click();
    });
    await waitFor(() => !mounted.host.textContent?.includes('3 selected'), 'selection not cleared');
    expect((await itemRepo.all()).map((i) => i.status).sort()).toEqual(['done', 'done', 'done']);
    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Complete 3 items']);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['Completed 3 items']);

    await act(async () => {
      await useUiStore.getState().undo();
    });
    await waitFor(
      () => bodyRows(mounted.host).every((row) => row.textContent?.includes('To Do')),
      'items not restored',
    );
    expect((await itemRepo.all()).map((i) => i.status).sort()).toEqual(['todo', 'todo', 'todo']);
    await unmount(mounted);
  });

  it('clears the selection on list/search/kind/status/archived changes; hidden items stay untouched', async () => {
    await itemRepo.create(createItem({ kind: 'task', title: 'Alpha hidden' }));
    await itemRepo.create(createItem({ kind: 'task', title: 'Beta visible' }));
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Alpha hidden');
    const apply = async (patch: Partial<Filters>) => {
      await act(async () => {
        useUiStore.getState().setFilters(patch);
      });
    };
    const expectCleared = async () => {
      await waitFor(
        () => !mounted.host.textContent?.includes('1 selected'),
        'selection was not cleared after filter change',
      );
      expect(buttonByText(mounted.host, 'Complete')).toBeUndefined();
    };
    const reselect = async () => {
      await waitForRow(mounted.host, 'Alpha hidden');
      await selectRow(mounted.host, 'Alpha hidden');
      await waitForText(mounted.host, '1 selected');
    };

    await selectRow(mounted.host, 'Alpha hidden');
    await waitForText(mounted.host, '1 selected');
    await apply({ search: 'Beta visible' });
    await expectCleared();
    await apply({ search: '' });
    await reselect();
    await apply({ kinds: ['event'] });
    await expectCleared();
    await apply({ kinds: [] });
    await reselect();
    await apply({ statuses: ['done'] });
    await expectCleared();
    await apply({ statuses: [] });
    await reselect();
    await apply({ listId: 'some-other-list' });
    await expectCleared();
    await apply({ listId: null });
    await reselect();
    const archivedLabel = Array.from(mounted.host.querySelectorAll('label')).find(
      (el) => el.textContent?.trim() === 'Archived',
    );
    await act(async () => {
      archivedLabel?.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    });
    await expectCleared();

    const alpha = (await itemRepo.all()).find((i) => i.title === 'Alpha hidden')!;
    expect(alpha.status).toBe('todo');
    expect(alpha.archivedAt).toBeNull();
    expect(alpha.listId).toBeNull();
    expect(useUiStore.getState().undoStack).toEqual([]);
    await unmount(mounted);
  });
});

describe('ListView inline add', () => {
  const inlineInput = (host: HTMLElement) =>
    host.querySelector<HTMLInputElement>('input[aria-label="Add item inline"]');

  async function openInline(host: HTMLElement): Promise<HTMLInputElement> {
    await act(async () => {
      buttonByText(host, 'Add item inline')!.click();
    });
    expect(inlineInput(host)).not.toBeNull();
    return inlineInput(host)!;
  }

  async function typeAndKey(input: HTMLInputElement, text: string, key: string): Promise<void> {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  }

  it('creates in the active list on Enter, keeps focus, and does not open the editor', async () => {
    await db.lists.add({
      id: 'list-1',
      name: 'Work',
      kind: 'project',
      color: 'accent',
      icon: 'list',
      order: 0,
      archivedAt: null,
      createdAt: 0,
      updatedAt: 0,
    });
    useUiStore.setState({
      filters: { ...DEFAULT_FILTERS, listId: 'list-1' },
    });
    const mounted = await mountList();
    const input = await openInline(mounted.host);
    await typeAndKey(input, 'Inline task', 'Enter');
    await waitForRow(mounted.host, 'Inline task');

    const stored = (await itemRepo.all()).find((i) => i.title === 'Inline task')!;
    expect(stored).toBeDefined();
    expect(stored.listId).toBe('list-1');
    expect(stored.kind).toBe('task');
    expect(useUiStore.getState().editor.open).toBe(false);
    expect(document.activeElement).toBe(inlineInput(mounted.host));
    expect(inlineInput(mounted.host)!.value).toBe('');
    await unmount(mounted);
  });

  it('falls back to Inbox (null listId) for All and Inbox selections', async () => {
    for (const [listId, label] of [
      [null, 'All'],
      ['inbox', 'Inbox'],
    ] as const) {
      await db.items.clear();
      useUiStore.setState({
        filters: { ...DEFAULT_FILTERS, listId },
        editor: { open: false, item: null, occurrenceKey: null, splitMode: 'all' },
      });
      const mounted = await mountList();
      const input = await openInline(mounted.host);
      const title = `${label} inline task`;
      await typeAndKey(input, title, 'Enter');
      await waitForRow(mounted.host, title);
      expect((await itemRepo.all()).find((i) => i.title === title)?.listId).toBeNull();
      expect(useUiStore.getState().editor.open).toBe(false);
      await unmount(mounted);
    }
  });

  it('ends inline editing on Esc without creating an item', async () => {
    const mounted = await mountList();
    const input = await openInline(mounted.host);
    await typeAndKey(input, 'Discarded task', 'Escape');
    expect(inlineInput(mounted.host)).toBeNull();
    expect(buttonByText(mounted.host, 'Add item inline')).toBeDefined();
    expect(await itemRepo.all()).toHaveLength(0);
    await unmount(mounted);
  });

  it('ends inline editing on blur without creating an item', async () => {
    const mounted = await mountList();
    const input = await openInline(mounted.host);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'Blurred task');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      input.blur();
    });
    await waitFor(() => inlineInput(mounted.host) === null, 'inline input did not end on blur');
    expect(await itemRepo.all()).toHaveLength(0);
    await unmount(mounted);
  });

  it('hides the inline input while the Archived view is on', async () => {
    const mounted = await mountList();
    await openInline(mounted.host);
    const toggleArchived = async () => {
      const box = Array.from(mounted.host.querySelectorAll('label'))
        .find((el) => el.textContent?.trim() === 'Archived')
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(box).not.toBeNull();
      await act(async () => {
        box!.click();
      });
    };
    await toggleArchived();
    expect(inlineInput(mounted.host)).toBeNull();
    expect(buttonByText(mounted.host, 'Add item inline')).toBeUndefined();
    await toggleArchived();
    await waitFor(
      () => buttonByText(mounted.host, 'Add item inline') !== undefined,
      'inline trigger did not return after leaving Archived',
    );
    await unmount(mounted);
  });
});

describe('ListView complete toggle (#174)', () => {
  it('completes and uncompletes from a 44px toggle distinct from the selection checkbox', async () => {
    const item = createItem({ kind: 'task', title: 'Toggle me' });
    await itemRepo.create(item);
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Toggle me');

    const toggle = () =>
      mounted.host.querySelector<HTMLButtonElement>('button[aria-label="Mark Toggle me done"]') ??
      mounted.host.querySelector<HTMLButtonElement>(
        'button[aria-label="Mark Toggle me not done"]',
      )!;
    const selection = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="Select Toggle me"]',
    );
    expect(selection).not.toBeNull();
    expect(toggle()).not.toBeNull();
    expect(toggle() as unknown as HTMLElement).not.toBe(selection);
    expect(toggle().className).toContain('h-11');
    expect(toggle().className).toContain('w-11');
    expect(toggle().className).toContain('motion-safe:transition-colors');
    expect(toggle().getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      toggle().click();
    });
    await waitFor(
      () => useUiStore.getState().toasts.some((t) => t.message === 'Completed “Toggle me”'),
      'complete toast did not appear',
    );
    expect((await itemRepo.get(item.id))!.status).toBe('done');
    expect(useUiStore.getState().toasts.at(-1)?.actionLabel).toBe('Undo');
    expect(useUiStore.getState().undoStack).toHaveLength(1);
    await waitFor(
      () => toggle().getAttribute('aria-pressed') === 'true',
      'toggle did not flip to pressed',
    );

    await act(async () => {
      toggle().click();
    });
    await waitFor(
      () => useUiStore.getState().toasts.some((t) => t.message === 'Reopened “Toggle me”'),
      'reopen toast did not appear',
    );
    expect((await itemRepo.get(item.id))!.status).toBe('todo');
    expect(useUiStore.getState().undoStack).toHaveLength(2);
    await unmount(mounted);
  });
});

describe('ListView progress counts and hide completed (#171)', () => {
  type Status = 'todo' | 'doing' | 'done' | 'cancelled';
  async function seed(
    title: string,
    status: Status,
    listId: string | null = null,
    archived = false,
  ) {
    const item = createItem({ kind: 'task', title, status, listId });
    await itemRepo.create(archived ? { ...item, archivedAt: Date.now() } : item);
  }
  function labelBox(host: HTMLElement, label: string): HTMLInputElement {
    const box = Array.from(host.querySelectorAll('label'))
      .find((el) => el.textContent?.trim() === label)
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(box).not.toBeNull();
    return box!;
  }
  async function toggleLabel(host: HTMLElement, label: string): Promise<void> {
    await act(async () => {
      labelBox(host, label).click();
    });
  }
  const sidebarButton = (host: HTMLElement, label: string) =>
    Array.from(host.querySelectorAll('button')).find((b) =>
      b.getAttribute('aria-label')?.startsWith(`${label}:`),
    );
  const rowsText = (host: HTMLElement) =>
    bodyRows(host)
      .map((r) => r.textContent ?? '')
      .join(' ');

  it('shows open/total per list with an aria-label spelling out both numbers', async () => {
    await db.lists.add({
      id: 'list-1',
      name: 'Work',
      kind: 'project',
      color: 'accent',
      icon: 'list',
      order: 0,
      archivedAt: null,
      createdAt: 0,
      updatedAt: 0,
    });
    await seed('Open work', 'todo', 'list-1');
    await seed('Doing work', 'doing', 'list-1');
    await seed('Done work', 'done', 'list-1');
    await seed('Cancelled work', 'cancelled', 'list-1');
    await seed('Archived open', 'todo', 'list-1', true);
    await seed('Inbox open', 'todo');
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Open work');
    expect(sidebarButton(mounted.host, 'Work')?.getAttribute('aria-label')).toBe(
      'Work: 2 open of 4 total',
    );
    expect(sidebarButton(mounted.host, 'Work')?.textContent).toContain('2/4');
    expect(sidebarButton(mounted.host, 'All items')?.getAttribute('aria-label')).toBe(
      'All items: 3 open of 5 total',
    );
    expect(sidebarButton(mounted.host, 'Inbox')?.getAttribute('aria-label')).toBe(
      'Inbox: 1 open of 1 total',
    );
    await unmount(mounted);
  });

  it('hides done+cancelled in main view only and bulk bar counts visible rows only', async () => {
    await seed('Open task', 'todo');
    await seed('Doing task', 'doing');
    await seed('Done task', 'done');
    await seed('Cancelled task', 'cancelled');
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Done task');
    await act(async () => {
      mounted.host.querySelector<HTMLInputElement>('input[aria-label="Select Done task"]')!.click();
    });
    await waitForText(mounted.host, '1 selected');
    await toggleLabel(mounted.host, 'Hide completed');
    await waitFor(
      () =>
        !rowsText(mounted.host).includes('Done task') &&
        !rowsText(mounted.host).includes('Cancelled task'),
      'completed rows did not hide',
    );
    expect(rowsText(mounted.host)).toContain('Open task');
    expect(rowsText(mounted.host)).toContain('Doing task');
    expect(mounted.host.textContent).not.toContain('1 selected');
    expect(buttonByText(mounted.host, 'Complete')).toBeUndefined();
    await toggleLabel(mounted.host, 'Hide completed');
    await waitForRow(mounted.host, 'Done task');
    await unmount(mounted);
  });

  it('leaves archived items unaffected by hide completed', async () => {
    await seed('Archived done', 'done', null, true);
    await seed('Archived cancelled', 'cancelled', null, true);
    await seed('Archived open', 'todo', null, true);
    const mounted = await mountList();
    await toggleLabel(mounted.host, 'Hide completed');
    await toggleLabel(mounted.host, 'Archived');
    await waitForRow(mounted.host, 'Archived done');
    await waitForRow(mounted.host, 'Archived cancelled');
    expect(rowsText(mounted.host)).toContain('Archived open');
    expect(labelBox(mounted.host, 'Hide completed').checked).toBe(true);
    await unmount(mounted);
  });

  it('shows a distinct empty state with one-tap unhide when hiding empties the list', async () => {
    await seed('Only done', 'done');
    await seed('Only cancelled', 'cancelled');
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Only done');
    await toggleLabel(mounted.host, 'Hide completed');
    await waitForText(mounted.host, 'All completed items hidden');
    expect(mounted.host.textContent).not.toContain('No items yet');
    expect(mounted.host.textContent).not.toContain('No items match');
    await act(async () => {
      buttonByText(mounted.host, 'Show completed')!.click();
    });
    await waitForRow(mounted.host, 'Only done');
    expect(labelBox(mounted.host, 'Hide completed').checked).toBe(false);
    await unmount(mounted);
  });
});

describe('ListView archived browsing (#198)', () => {
  async function toggleArchived(host: HTMLElement): Promise<void> {
    const box = Array.from(host.querySelectorAll('label'))
      .find((el) => el.textContent?.trim() === 'Archived')
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(box).not.toBeNull();
    await act(async () => {
      box!.click();
    });
  }
  async function seedArchived(title: string, archivedAt: number, start: string): Promise<void> {
    await itemRepo.create({
      ...createItem({ kind: 'task', title, start }),
      archivedAt,
    });
  }
  const rowWith = (host: HTMLElement, title: string) =>
    bodyRows(host).find((r) => r.textContent?.includes(title));

  it('shows Nothing archived with Show live items and a 0 count, not the Add-item trap', async () => {
    const mounted = await mountList();
    await waitForText(mounted.host, 'No items yet');
    await toggleArchived(mounted.host);
    await waitForText(mounted.host, 'Nothing archived');
    expect(mounted.host.textContent).not.toContain('No items yet');
    expect(buttonByText(mounted.host, 'Add item')).toBeUndefined();
    expect(mounted.host.textContent).toContain('0 archived');
    await act(async () => {
      buttonByText(mounted.host, 'Show live items')!.click();
    });
    await waitForText(mounted.host, 'No items yet');
    await unmount(mounted);
  });

  it('keeps No items match when another filter is active in archived view', async () => {
    await seedArchived('Filtered archived', new Date(2026, 0, 15, 12).getTime(), '2026-01-01');
    useUiStore.setState({
      filters: { ...DEFAULT_FILTERS, search: 'zzz-no-match' },
    });
    const mounted = await mountList();
    await toggleArchived(mounted.host);
    await waitForText(mounted.host, 'No items match');
    expect(mounted.host.textContent).not.toContain('Nothing archived');
    await unmount(mounted);
  });

  it('shows the archived count and Archived <date> rows, sortable by archivedAt', async () => {
    await seedArchived('Older archived', new Date(2026, 0, 15, 12).getTime(), '2026-12-01');
    await seedArchived('Newer archived', new Date(2026, 5, 20, 12).getTime(), '2026-01-01');
    const mounted = await mountList();
    await waitForText(mounted.host, '2 archived');
    await toggleArchived(mounted.host);
    await waitForRow(mounted.host, 'Older archived');
    expect(rowWith(mounted.host, 'Older archived')!.textContent).toContain('Archived 2026-01-15');
    expect(rowWith(mounted.host, 'Older archived')!.textContent).not.toContain('2026-12-01');
    expect(rowWith(mounted.host, 'Newer archived')!.textContent).toContain('Archived 2026-06-20');
    const titles = () =>
      bodyRows(mounted.host).map((r) => (r.textContent?.includes('Older') ? 'Older' : 'Newer'));
    expect(titles()[0]).toBe('Newer');
    await act(async () => {
      sortButton(mounted.host, 'Archived').click();
    });
    expect(sortState(mounted.host, 'Archived')).toBe('ascending');
    expect(titles()[0]).toBe('Older');
    await act(async () => {
      sortButton(mounted.host, 'Archived').click();
    });
    expect(sortState(mounted.host, 'Archived')).toBe('descending');
    expect(titles()[0]).toBe('Newer');
    await unmount(mounted);
  });

  it('restores a single archived row via its per-row Restore button only', async () => {
    await seedArchived('Restore me row', new Date(2026, 0, 15, 12).getTime(), '2026-01-01');
    await seedArchived('Keep archived', new Date(2026, 0, 16, 12).getTime(), '2026-01-02');
    const mounted = await mountList();
    await waitForText(mounted.host, '2 archived');
    expect(mounted.host.querySelector('button[aria-label="Restore Restore me row"]')).toBeNull();
    await toggleArchived(mounted.host);
    await waitForRow(mounted.host, 'Restore me row');
    const restore = mounted.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Restore Restore me row"]',
    );
    expect(restore).not.toBeNull();
    await act(async () => {
      restore!.click();
    });
    await waitFor(
      () => !bodyRows(mounted.host).some((r) => r.textContent?.includes('Restore me row')),
      'per-row restored row did not leave archived view',
    );
    const stored = await itemRepo.all();
    expect(stored.find((i) => i.title === 'Restore me row')?.archivedAt).toBeNull();
    expect(stored.find((i) => i.title === 'Keep archived')?.archivedAt).not.toBeNull();
    await unmount(mounted);
  });
});

describe('ListView shared filters (#180)', () => {
  const click = async (host: HTMLElement, label: string) => {
    const btn =
      buttonByText(host, label) ??
      Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.getAttribute('aria-label') === label,
      );
    expect(btn, label).toBeDefined();
    await act(async () => btn!.click());
  };
  const seed = async (
    items: { kind: 'task' | 'note'; title: string; status?: 'todo' | 'doing' | 'done' }[],
  ) => {
    for (const i of items) await itemRepo.create(createItem(i));
  };

  it('multi-status selects two values without collapsing to all', async () => {
    await seed([
      { kind: 'task', title: 'Todo one', status: 'todo' },
      { kind: 'task', title: 'Doing one', status: 'doing' },
      { kind: 'task', title: 'Done one', status: 'done' },
    ]);
    const mounted = await mountList();
    const host = mounted.host;
    await waitForRow(host, 'Todo one');
    await click(host, 'Filter by status To Do');
    await click(host, 'Filter by status In Progress');
    await waitForRow(host, 'Doing one');
    expect(useUiStore.getState().filters.statuses).toEqual(['todo', 'doing']);
    const rows = bodyRows(host)
      .map((r) => r.textContent ?? '')
      .join(' ');
    expect(rows).toContain('Todo one');
    expect(rows).toContain('Doing one');
    expect(rows).not.toContain('Done one');
    expect(host.textContent).toContain('2 of 3 items');
    await unmount(mounted);
  });

  it('clears a single chip and all chips', async () => {
    await seed([
      { kind: 'task', title: 'Task A' },
      { kind: 'note', title: 'Note B' },
    ]);
    const mounted = await mountList();
    const host = mounted.host;
    await waitForRow(host, 'Task A');
    await click(host, 'Filter by kind Task');
    await click(host, 'Filter by status To Do');
    await waitForText(host, 'Task');
    await click(host, 'Clear filter Task');
    expect(useUiStore.getState().filters.kinds).toEqual([]);
    expect(useUiStore.getState().filters.statuses).toEqual(['todo']);
    await click(host, 'Clear all');
    expect(useUiStore.getState().filters.statuses).toEqual([]);
    await waitForRow(host, 'Note B');
    await unmount(mounted);
  });
});

describe('ListView list rename and delete (#139)', () => {
  const seedList = async (id: string, name: string, order: number) =>
    listRepo.create({
      id,
      name,
      kind: 'project',
      color: 'accent',
      icon: 'list',
      order,
      archivedAt: null,
      createdAt: 0,
      updatedAt: 0,
    });
  const renameBtn = (h: HTMLElement, n: string) =>
    h.querySelector<HTMLButtonElement>(`button[aria-label="Rename list ${n}"]`);
  const deleteBtn = (h: HTMLElement, n: string) =>
    h.querySelector<HTMLButtonElement>(`button[aria-label="Delete list ${n}"]`);
  const renameInput = (h: HTMLElement) =>
    h.querySelector<HTMLInputElement>('input[aria-label="List name"]');
  const sidebarBtn = (h: HTMLElement, label: string) =>
    [...h.querySelectorAll('button')].find((b) =>
      b.getAttribute('aria-label')?.startsWith(`${label}:`),
    );
  async function setVal(input: HTMLInputElement, text: string): Promise<void> {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  const key = (input: HTMLInputElement, k: string) =>
    act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
  async function openRename(h: HTMLElement, name: string): Promise<HTMLInputElement> {
    await act(async () => renameBtn(h, name)!.click());
    return renameInput(h)!;
  }

  it('renames on Enter (trimmed), persists, and updates sidebar + picker labels', async () => {
    await seedList('list-1', 'Work', 0);
    await itemRepo.create(createItem({ kind: 'task', title: 'Pick me' }));
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Pick me');
    const input = await openRename(mounted.host, 'Work');
    expect(input.value).toBe('Work');
    await setVal(input, '  Personal projects  ');
    await key(input, 'Enter');
    await waitForText(mounted.host, 'Personal projects');
    expect((await listRepo.all()).find((l) => l.id === 'list-1')?.name).toBe('Personal projects');
    expect(sidebarBtn(mounted.host, 'Personal projects')).toBeDefined();
    expect(sidebarBtn(mounted.host, 'Work')).toBeUndefined();
    expect(renameInput(mounted.host)).toBeNull();
    await act(async () => {
      mounted.host.querySelector<HTMLInputElement>('input[aria-label="Select Pick me"]')!.click();
    });
    await waitForText(mounted.host, '1 selected');
    const options = Array.from(
      mounted.host.querySelectorAll('select[aria-label="Move selected to list"] option'),
    ).map((o) => o.textContent?.trim());
    expect(options).toContain('Personal projects');
    expect(options).not.toContain('Work');
    await unmount(mounted);
  });

  it('rejects blank and >120-char names (editor stays open), and Esc cancels without persisting', async () => {
    await seedList('list-1', 'Work', 0);
    const mounted = await mountList();
    await waitForText(mounted.host, 'Work');
    let input = await openRename(mounted.host, 'Work');
    await setVal(input, '   ');
    await key(input, 'Enter');
    expect(renameInput(mounted.host)?.value).toBe('   ');
    expect(mounted.host.querySelector('[role="alert"]')?.textContent).toContain('non-empty');
    await setVal(input, 'x'.repeat(121));
    await key(input, 'Enter');
    expect(renameInput(mounted.host)?.value).toBe('x'.repeat(121));
    expect(mounted.host.querySelector('[role="alert"]')?.textContent).toContain('120');
    expect((await listRepo.all()).find((l) => l.id === 'list-1')?.name).toBe('Work');
    await key(input, 'Escape');
    expect(renameInput(mounted.host)).toBeNull();
    expect(sidebarBtn(mounted.host, 'Work')).toBeDefined();
    input = await openRename(mounted.host, 'Work');
    await setVal(input, 'Discarded name');
    await key(input, 'Escape');
    expect(renameInput(mounted.host)).toBeNull();
    expect((await listRepo.all()).find((l) => l.id === 'list-1')?.name).toBe('Work');
    await unmount(mounted);
  });

  it('confirming delete removes the list, moves items to Inbox, and updates counts', async () => {
    await seedList('list-1', 'Work', 0);
    await seedList('list-2', 'Home', 1);
    await itemRepo.create(createItem({ kind: 'task', title: 'Work task', listId: 'list-1' }));
    await itemRepo.create(createItem({ kind: 'task', title: 'Home task', listId: 'list-2' }));
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Work task');
    expect(sidebarBtn(mounted.host, 'Work')?.getAttribute('aria-label')).toBe(
      'Work: 1 open of 1 total',
    );
    await act(async () => deleteBtn(mounted.host, 'Work')!.click());
    const dialog = mounted.host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toMatch(/Work[\s\S]*1 item[\s\S]*Inbox/);
    const confirm = [...dialog.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Delete list',
    )!;
    await act(async () => confirm.click());
    await waitFor(() => !mounted.host.textContent?.includes('Work:'), 'list did not disappear');
    expect((await listRepo.all()).map((l) => l.id)).toEqual(['list-2']);
    const stored = await itemRepo.all();
    expect(stored).toHaveLength(2);
    expect(stored.find((i) => i.title === 'Work task')?.listId).toBeNull();
    expect(stored.find((i) => i.title === 'Home task')?.listId).toBe('list-2');
    expect(sidebarBtn(mounted.host, 'Inbox')?.getAttribute('aria-label')).toBe(
      'Inbox: 1 open of 1 total',
    );
    expect(useUiStore.getState().filters.listId).toBeNull();
    await unmount(mounted);
  });

  it('cancelling delete is a no-op; remaining orders stay and new lists get a unique order', async () => {
    await seedList('list-1', 'Alpha', 0);
    await seedList('list-2', 'Beta', 1);
    await itemRepo.create(createItem({ kind: 'task', title: 'Beta task', listId: 'list-2' }));
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Beta task');
    await act(async () => deleteBtn(mounted.host, 'Beta')!.click());
    const dialog = mounted.host.querySelector('[role="dialog"]')!;
    const cancel = [...dialog.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Cancel',
    )!;
    await act(async () => cancel.click());
    expect(mounted.host.querySelector('[role="dialog"]')).toBeNull();
    expect((await listRepo.all()).map((l) => l.name)).toEqual(['Alpha', 'Beta']);
    expect((await itemRepo.all()).find((i) => i.title === 'Beta task')?.listId).toBe('list-2');
    await act(async () => deleteBtn(mounted.host, 'Beta')!.click());
    const dialog2 = mounted.host.querySelector('[role="dialog"]')!;
    const confirm = [...dialog2.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Delete list',
    )!;
    await act(async () => confirm.click());
    await waitFor(
      () => !(mounted.host.textContent ?? '').includes('Beta:'),
      'deleted list did not disappear',
    );
    expect((await listRepo.all()).map((l) => [l.name, l.order])).toEqual([['Alpha', 0]]);
    const newListInput = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="New list name"]',
    )!;
    await setVal(newListInput, 'Delta');
    await key(newListInput, 'Enter');
    await waitForText(mounted.host, 'Delta');
    const after = await listRepo.all();
    expect(after.map((l) => l.name).sort()).toEqual(['Alpha', 'Delta']);
    expect(new Set(after.map((l) => l.order)).size).toBe(after.length);
    await unmount(mounted);
  });
});

describe('ListView row drag (#114 Part B)', () => {
  function titleButton(host: HTMLElement, text: string): HTMLButtonElement {
    const btn = Array.from(host.querySelectorAll('button')).find(
      (el) => el.textContent?.includes(text) && !el.getAttribute('aria-label')?.startsWith('Mark'),
    );
    expect(btn, `title button "${text}"`).toBeDefined();
    return btn!;
  }
  it('row title is a focusable dnd activator; click opens editor', async () => {
    await itemRepo.create(createItem({ kind: 'task', title: 'Draggable row' }));
    const mounted = await mountList();
    await waitForRow(mounted.host, 'Draggable row');
    const btn = titleButton(mounted.host, 'Draggable row');
    expect(btn.getAttribute('tabindex')).toBe('0');
    expect(btn.getAttribute('role')).toBe('button');
    await act(async () => btn.click());
    expect(useUiStore.getState().editor.open).toBe(true);
    expect(useUiStore.getState().editor.item?.title).toBe('Draggable row');
    await unmount(mounted);
  });
  it('archived row title is not a drag activator', async () => {
    await itemRepo.create({
      ...createItem({ kind: 'task', title: 'Archived row' }),
      archivedAt: Date.now(),
    });
    const mounted = await mountList();
    const label = Array.from(mounted.host.querySelectorAll('label')).find(
      (el) => el.textContent?.trim() === 'Archived',
    );
    await act(async () =>
      label!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await waitForRow(mounted.host, 'Archived row');
    const btn = titleButton(mounted.host, 'Archived row');
    expect(btn.getAttribute('tabindex')).not.toBe('0');
    await unmount(mounted);
  });
});
