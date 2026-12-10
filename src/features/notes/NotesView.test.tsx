// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotesView } from './NotesView';
import { db } from '@/db/schema';
import { itemRepo } from '@/db/repository';
import { useUiStore } from '@/store/useUiStore';
import { NOTE_TITLE_MAX } from '@/domain/quickadd';
import { createItem } from '@/domain/itemFactory';
import type { Item } from '@/types';

interface Mounted {
  host: HTMLElement;
  root: Root;
}

async function mountNotes(): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<NotesView />);
  });
  return { host, root };
}

async function unmount({ host, root }: Mounted): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

async function type(host: HTMLElement, text: string): Promise<void> {
  const textarea = host.querySelector('textarea');
  expect(textarea).not.toBeNull();
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(textarea, text);
    textarea!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function addNote(host: HTMLElement): Promise<void> {
  const button = Array.from(host.querySelectorAll('button')).find((el) =>
    el.textContent?.includes('Add note'),
  );
  expect(button).toBeDefined();
  await act(async () => {
    button!.click();
  });
}

/** The item is written through Dexie, so the write lands asynchronously. */
async function waitForNote(): Promise<Item> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const note = (await itemRepo.all()).find((i) => i.kind === 'note');
    if (note) return note;
  }
  throw new Error('note was never persisted');
}

beforeEach(async () => {
  await db.items.clear();
  useUiStore.setState({ toasts: [], undoStack: [] });
});

afterAll(async () => {
  await db.delete();
});

async function waitForPin(host: HTMLElement, pressed: string): Promise<HTMLButtonElement> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="Toggle pin"]');
    if (button?.getAttribute('aria-pressed') === pressed) return button;
  }
  throw new Error(`pin never became ${pressed}`);
}

describe('NotesView pin toggle', () => {
  it('reflects the current pin state with aria-pressed and updates after toggling', async () => {
    await itemRepo.create(createItem({ kind: 'note', title: 'Pinned thought' }));
    const mounted = await mountNotes();

    const before = await waitForPin(mounted.host, 'false');
    await act(async () => {
      before.click();
    });

    const after = await waitForPin(mounted.host, 'true');
    expect(after).not.toBe(before);
    await unmount(mounted);
  });
});

async function waitForText(host: HTMLElement, text: string, present = true): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if ((host.textContent?.includes(text) ?? false) === present) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`timed out waiting for "${text}" present=${present}: ${host.textContent ?? ''}`);
}

async function setSearch(host: HTMLElement, text: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Search notes"]');
  expect(input).not.toBeNull();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(input, text);
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function tagButton(host: HTMLElement, tag: string): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>(`button[aria-label="Filter by tag ${tag}"]`);
  expect(button).not.toBeNull();
  return button!;
}

async function clickClear(host: HTMLElement): Promise<void> {
  const clear = Array.from(host.querySelectorAll('button')).find((el) =>
    el.textContent?.includes('Clear filters'),
  );
  expect(clear).toBeDefined();
  await act(async () => {
    clear!.click();
  });
}

async function mountSeeded(): Promise<Mounted> {
  await itemRepo.create(
    createItem({ kind: 'note', title: 'ZebraTitle', notes: 'plain body', tags: ['red'] }),
  );
  await itemRepo.create(
    createItem({ kind: 'note', title: 'PlainTitle', notes: 'quixotic body', tags: ['blue'] }),
  );
  await itemRepo.create(
    createItem({ kind: 'note', title: 'OtherTitle', notes: 'plain body', tags: ['crimson'] }),
  );
  const mounted = await mountNotes();
  await waitForText(mounted.host, 'ZebraTitle');
  return mounted;
}

describe('NotesView search and tag filtering', () => {
  const titles = ['ZebraTitle', 'PlainTitle', 'OtherTitle'];
  it.each([
    ['title', 'zebra', 'ZebraTitle'],
    ['body', 'QUIXOTIC', 'PlainTitle'],
    ['tag', 'CRIMSON', 'OtherTitle'],
  ])('filters by %s case-insensitively', async (_field, query, expected) => {
    const mounted = await mountSeeded();
    await setSearch(mounted.host, query);
    await waitForText(
      mounted.host,
      titles.find((t) => t !== expected)!,
      false,
    );
    expect(mounted.host.textContent).toContain(expected);
    for (const title of titles.filter((t) => t !== expected)) {
      expect(mounted.host.textContent).not.toContain(title);
    }
    await unmount(mounted);
  });

  it('filters by tag chip, indicates it, and clears back to the full list', async () => {
    const mounted = await mountSeeded();
    await act(async () => {
      tagButton(mounted.host, 'red').click();
    });
    await waitForText(mounted.host, 'PlainTitle', false);
    expect(mounted.host.textContent).toContain('ZebraTitle');
    expect(mounted.host.textContent).not.toContain('OtherTitle');
    expect(tagButton(mounted.host, 'red').getAttribute('aria-pressed')).toBe('true');
    await clickClear(mounted.host);
    await waitForText(mounted.host, 'PlainTitle');
    expect(mounted.host.textContent).toContain('OtherTitle');
    expect(tagButton(mounted.host, 'red').getAttribute('aria-pressed')).toBe('false');
    await unmount(mounted);
  });

  it('shows a distinct no-results state with a clear action', async () => {
    const mounted = await mountSeeded();
    await setSearch(mounted.host, 'no-such-note-text');
    await waitForText(mounted.host, 'No matching notes');
    expect(mounted.host.textContent).not.toContain('No notes yet');
    expect(mounted.host.textContent).not.toContain('ZebraTitle');
    await clickClear(mounted.host);
    await waitForText(mounted.host, 'ZebraTitle');
    await unmount(mounted);
  });

  it('keeps the no-notes-yet state when there are no notes', async () => {
    const mounted = await mountNotes();
    await waitForText(mounted.host, 'No notes yet');
    expect(mounted.host.textContent).not.toContain('No matching notes');
    await unmount(mounted);
  });

  it('renders no empty All notes section when all pinned; pin target is 44px', async () => {
    await itemRepo.create(
      createItem({ kind: 'note', title: 'OnlyPinned', data: { pinned: true } }),
    );
    const mounted = await mountNotes();
    await waitForText(mounted.host, 'OnlyPinned');
    expect(mounted.host.textContent).toContain('Pinned');
    expect(mounted.host.textContent).not.toContain('All notes');
    const pin = mounted.host.querySelector<HTMLButtonElement>('button[aria-label="Toggle pin"]');
    expect(pin!.className).toContain('h-11 w-11');
    await unmount(mounted);
  });
});

describe('NotesView quick add', () => {
  it('stores a 200-character single line without dropping characters', async () => {
    const text = 'n'.repeat(200);
    const mounted = await mountNotes();
    await type(mounted.host, text);
    await addNote(mounted.host);

    const note = await waitForNote();
    expect(note.title).toHaveLength(NOTE_TITLE_MAX);
    expect(note.title + note.notes).toBe(text);
    await unmount(mounted);
  });

  it('maps a multi-line draft to title and body', async () => {
    const mounted = await mountNotes();
    await type(mounted.host, 'Groceries\nmilk\neggs');
    await addNote(mounted.host);

    const note = await waitForNote();
    expect(note.title).toBe('Groceries');
    expect(note.notes).toBe('milk\neggs');
    await unmount(mounted);
  });

  it('clears the draft after adding so the note cannot be added twice', async () => {
    const mounted = await mountNotes();
    await type(mounted.host, 'single entry');
    await addNote(mounted.host);
    await waitForNote();

    expect(mounted.host.querySelector('textarea')!.value).toBe('');
    expect(await itemRepo.all()).toHaveLength(1);
    await unmount(mounted);
  });
});

describe('NotesView duplicate (#183)', () => {
  it('duplicates a note as a fresh todo copy, keeps pin, opens it, leaves original', async () => {
    const note = createItem({
      kind: 'note',
      title: 'KeepMe',
      notes: 'body',
      tags: ['red'],
      data: { pinned: true },
    });
    await itemRepo.create(note);
    const mounted = await mountNotes();
    await waitForText(mounted.host, 'KeepMe');
    const btn = mounted.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Duplicate note KeepMe"]',
    );
    expect(btn).not.toBeNull();
    expect(btn!.title).toContain('children are not copied');
    await act(async () => {
      btn!.click();
    });
    for (let i = 0; i < 200; i++) {
      await tick2();
      if ((await itemRepo.all()).filter((x) => x.kind === 'note').length >= 2) break;
    }
    const notes = (await itemRepo.all()).filter((x) => x.kind === 'note');
    expect(notes).toHaveLength(2);
    const clone = notes.find((n) => n.id !== note.id)!;
    expect(clone).toMatchObject({
      title: 'KeepMe',
      notes: 'body',
      tags: ['red'],
      status: 'todo',
      completedAt: null,
    });
    expect(clone.history).toEqual([]);
    expect((clone as Extract<Item, { kind: 'note' }>).data.pinned).toBe(true);
    expect(useUiStore.getState().editor.item?.id).toBe(clone.id);
    expect((await itemRepo.get(note.id))!.title).toBe('KeepMe');
    await unmount(mounted);
  });
});

async function tick2() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
}
