// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DndContext } from '@dnd-kit/core';
import { MatrixView } from './MatrixView';
import { itemRepo, settingsRepo } from '@/db/repository';
import { db } from '@/db/schema';
import { createItem } from '@/domain/itemFactory';
import { formatISODate } from '@/lib/date';
import { DEFAULT_SETTINGS, type AppSettings } from '@/types/settings';
import { useUiStore } from '@/store/useUiStore';
import { setPriority } from '@/domain/itemActions';

vi.mock('@/domain/itemActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domain/itemActions')>();
  return { ...actual, setPriority: vi.fn(actual.setPriority) };
});

interface Mounted {
  host: HTMLElement;
  root: Root;
}

async function mountMatrix(): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <DndContext>
        <MatrixView />
      </DndContext>,
    );
  });
  return { host, root };
}

async function unmount({ host, root }: Mounted): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

async function waitUntil(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (check()) return;
  }
  throw new Error(label);
}

function hideDoneCheckbox(host: HTMLElement): HTMLInputElement {
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(box).not.toBeNull();
  return box!;
}

async function editSelect(el: Element, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function moveToQuadrantSelects(host: HTMLElement): HTMLSelectElement[] {
  const labelById = new Map(
    [...host.querySelectorAll('label')].map((l) => [l.htmlFor, l.textContent ?? '']),
  );
  return [...host.querySelectorAll<HTMLSelectElement>('select')].filter(
    (s) => labelById.get(s.id) === 'Move to quadrant',
  );
}

function quadrantCardCount(host: HTMLElement, title: string, quadrantTitle: string): boolean {
  const heading = [...host.querySelectorAll('h2')].find((h) => h.textContent === quadrantTitle);
  expect(heading, `quadrant heading "${quadrantTitle}"`).toBeDefined();
  const section = heading!.closest('.card') as HTMLElement;
  return (section.textContent ?? '').includes(title);
}

function quadrantCountBadge(host: HTMLElement, quadrantTitle: string): string {
  const heading = [...host.querySelectorAll('h2')].find((h) => h.textContent === quadrantTitle);
  expect(heading, `quadrant heading "${quadrantTitle}"`).toBeDefined();
  const section = heading!.closest('.card') as HTMLElement;
  const badge = section.querySelector('span.rounded-full');
  expect(badge, `count badge for "${quadrantTitle}"`).not.toBeNull();
  return badge!.textContent ?? '';
}

beforeEach(async () => {
  vi.mocked(setPriority).mockClear();
  useUiStore.setState({
    editor: { open: false, item: null, occurrenceKey: null, splitMode: 'all' },
  });
  await itemRepo.replaceAll([
    createItem({ kind: 'task', title: 'Open matrix task' }),
    createItem({ kind: 'task', title: 'Done matrix task', status: 'done' }),
  ]);
  await settingsRepo.set('app', { ...DEFAULT_SETTINGS });
});

afterAll(async () => {
  await db.delete();
});

describe('MatrixView hideDone persistence', () => {
  it('persists Hide completed off across remount', async () => {
    const mounted = await mountMatrix();
    await waitUntil(
      () =>
        hideDoneCheckbox(mounted.host).checked &&
        (mounted.host.textContent ?? '').includes('Open matrix task') &&
        !(mounted.host.textContent ?? '').includes('Done matrix task'),
      'matrix did not render with done items hidden',
    );

    await act(async () => {
      hideDoneCheckbox(mounted.host).click();
    });
    for (let attempt = 0; attempt < 200; attempt++) {
      const s = await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS);
      if (s.matrixHideDone === false) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (attempt === 199) throw new Error('matrixHideDone was not persisted');
    }
    await unmount(mounted);

    const remounted = await mountMatrix();
    await waitUntil(
      () =>
        !hideDoneCheckbox(remounted.host).checked &&
        (remounted.host.textContent ?? '').includes('Done matrix task'),
      'matrixHideDone preference was not restored',
    );
    expect(hideDoneCheckbox(remounted.host).checked).toBe(false);
    await unmount(remounted);
  });
});

describe('MatrixView move-to-quadrant select (#173)', () => {
  async function seedQuadrantItems() {
    await itemRepo.replaceAll([
      createItem({
        kind: 'task',
        title: 'Urgent important task',
        urgency: 'high',
        importance: 'high',
      }),
      createItem({
        kind: 'task',
        title: 'Quiet low task',
        urgency: 'low',
        importance: 'low',
      }),
    ]);
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS });
  }

  it('renders a native Move to quadrant select listing all 4 quadrants with current selected', async () => {
    await seedQuadrantItems();
    const mounted = await mountMatrix();
    await waitUntil(
      () => moveToQuadrantSelects(mounted.host).length === 2,
      'move-to-quadrant selects did not render',
    );

    const selects = moveToQuadrantSelects(mounted.host);
    const urgent = selects.find((s) =>
      s.closest('.card')?.textContent?.includes('Urgent important task'),
    );
    expect(urgent, 'select for urgent task').toBeDefined();
    expect(urgent!.tagName).toBe('SELECT');
    expect([...urgent!.options].map((o) => o.value)).toEqual(['q1', 'q2', 'q3', 'q4']);
    expect([...urgent!.options].map((o) => o.textContent)).toEqual([
      'Do First',
      'Schedule',
      'Delegate',
      'Eliminate',
    ]);
    expect(urgent!.value).toBe('q1');

    const label = mounted.host.querySelector(`label[for="${urgent!.id}"]`);
    expect(label?.textContent).toBe('Move to quadrant');
    expect(urgent!.id).toBeTruthy();

    const quiet = selects.find((s) => s !== urgent);
    expect(quiet!.value).toBe('q4');
    await unmount(mounted);
  });

  it('changing a card select calls setPriority, moves the card, and updates quadrant counts without opening the editor', async () => {
    await seedQuadrantItems();
    const mounted = await mountMatrix();
    await waitUntil(
      () => moveToQuadrantSelects(mounted.host).length === 2,
      'move-to-quadrant selects did not seed',
    );
    expect(quadrantCardCount(mounted.host, 'Urgent important task', 'Do First')).toBe(true);
    expect(quadrantCountBadge(mounted.host, 'Do First')).toBe('1');
    expect(quadrantCountBadge(mounted.host, 'Schedule')).toBe('0');

    const select = moveToQuadrantSelects(mounted.host).find((s) =>
      s.closest('.card')?.textContent?.includes('Urgent important task'),
    );
    expect(select).toBeDefined();
    await editSelect(select!, 'q2');

    expect(setPriority).toHaveBeenCalledTimes(1);
    const [itemArg, urgencyArg, importanceArg] = vi.mocked(setPriority).mock.calls[0];
    expect(itemArg.title).toBe('Urgent important task');
    expect(urgencyArg).toBe('low');
    expect(importanceArg).toBe('high');

    await waitUntil(
      () =>
        quadrantCardCount(mounted.host, 'Urgent important task', 'Schedule') &&
        !quadrantCardCount(mounted.host, 'Urgent important task', 'Do First'),
      'card did not move to Schedule quadrant',
    );
    expect(quadrantCountBadge(mounted.host, 'Do First')).toBe('0');
    expect(quadrantCountBadge(mounted.host, 'Schedule')).toBe('1');
    expect(useUiStore.getState().editor.open).toBe(false);
    await unmount(mounted);
  });

  it('select interaction does not start dragging (select sits outside the card drag handle)', async () => {
    await seedQuadrantItems();
    const mounted = await mountMatrix();
    await waitUntil(
      () => moveToQuadrantSelects(mounted.host).length === 2,
      'move-to-quadrant selects did not seed for drag probe',
    );

    const select = moveToQuadrantSelects(mounted.host)[0];
    // dnd-kit draggable listeners (onPointerDown/onKeyDown) are spread only on the
    // title button in ItemCard; the select must not be inside that element.
    const titleButton = select.closest('button');
    expect(titleButton).toBeNull();
    expect(select.tagName).toBe('SELECT');
    // The select wrapper sits in the card footer, a sibling of the title button row.
    const card = select.closest('.card') as HTMLElement;
    expect(card.contains(select)).toBe(true);
    await unmount(mounted);
  });
});

describe('MatrixView collapse and cap (#176)', () => {
  function sectionOf(host: HTMLElement, title: string): HTMLElement {
    const heading = [...host.querySelectorAll('h2')].find((h) => h.textContent === title);
    expect(heading, `quadrant heading "${title}"`).toBeDefined();
    return heading!.closest('.card') as HTMLElement;
  }

  function collapseButton(host: HTMLElement, title: string): HTMLButtonElement {
    const section = sectionOf(host, title);
    const btn = section.querySelector<HTMLButtonElement>('button[aria-expanded]');
    expect(btn, `collapse toggle for "${title}"`).not.toBeNull();
    return btn!;
  }

  function Q1Cards(host: HTMLElement): number {
    return moveToQuadrantSelects(host).filter((s) =>
      s.closest('.card')?.textContent?.match(/Q1 task \d+/),
    ).length;
  }

  function showMoreButton(section: HTMLElement): HTMLButtonElement | null {
    return (
      ([...section.querySelectorAll('button')].find((b) =>
        /^\+?\d* ?(more|Show less)$/.test(b.textContent?.trim() ?? ''),
      ) as HTMLButtonElement | undefined) ?? null
    );
  }

  async function seedCapItems() {
    const q1 = Array.from({ length: 7 }, (_, i) => ({
      ...createItem({
        kind: 'task',
        title: `Q1 task ${i + 1}`,
        urgency: 'high',
        importance: 'high',
      }),
      createdAt: 1000 - i,
      updatedAt: 1000 - i,
    }));
    const q4 = createItem({
      kind: 'task',
      title: 'Q4 task',
      urgency: 'low',
      importance: 'low',
    });
    await itemRepo.replaceAll([...q1, q4]);
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, matrixHideDone: true });
  }

  it('caps expanded quadrant at 5, +N more expands all, Show less re-caps, aria-expanded tracks both', async () => {
    await seedCapItems();
    const mounted = await mountMatrix();
    const { host } = mounted;
    await waitUntil(
      () => showMoreButton(sectionOf(host, 'Do First'))?.textContent?.trim() === '+2 more',
      'cap seed did not render',
    );
    const section = sectionOf(host, 'Do First');
    expect(Q1Cards(host)).toBe(5);
    const moreButton = showMoreButton(section);
    expect(moreButton?.textContent?.trim()).toBe('+2 more');
    expect(moreButton?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      moreButton!.click();
    });
    expect(Q1Cards(host)).toBe(7);
    expect(showMoreButton(section)?.getAttribute('aria-expanded')).toBe('true');
    expect(showMoreButton(section)?.textContent?.trim()).toBe('Show less');
    await act(async () => {
      showMoreButton(section)!.click();
    });
    expect(Q1Cards(host)).toBe(5);
    expect(showMoreButton(section)?.getAttribute('aria-expanded')).toBe('false');
    await unmount(mounted);
  });

  it('collapses one quadrant independently: header/count stay, cards/Add hidden, others unaffected', async () => {
    await seedCapItems();
    const mounted = await mountMatrix();
    const { host } = mounted;
    await waitUntil(
      () => (host.textContent ?? '').includes('Q4 task'),
      'collapse seed did not render',
    );
    const toggle = collapseButton(host, 'Do First');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      toggle.click();
    });
    const collapsed = sectionOf(host, 'Do First');
    expect(collapsed.textContent).toContain('Do First');
    expect(quadrantCountBadge(host, 'Do First')).toBe('7');
    expect(collapsed.textContent).not.toContain('Q1 task 1');
    expect(Q1Cards(host)).toBe(0);
    expect(collapseButton(host, 'Do First').getAttribute('aria-expanded')).toBe('false');
    const expandedOther = sectionOf(host, 'Eliminate');
    expect(expandedOther.textContent).toContain('Q4 task');
    expect(collapseButton(host, 'Eliminate').getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      collapseButton(host, 'Do First').click();
    });
    expect(Q1Cards(host)).toBe(5);
    await unmount(mounted);
  });

  it('hideDone shrinks counts when done items exist and they stay hidden while expanded', async () => {
    await itemRepo.replaceAll([
      ...Array.from({ length: 6 }, (_, i) => ({
        ...createItem({
          kind: 'task',
          title: `Open q2 ${i + 1}`,
          urgency: 'low',
          importance: 'high',
        }),
        updatedAt: 2000 + i,
      })),
      createItem({
        kind: 'task',
        title: 'Done q2',
        status: 'done',
        urgency: 'low',
        importance: 'high',
      }),
    ]);
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, matrixHideDone: true });
    const mounted = await mountMatrix();
    const { host } = mounted;
    await waitUntil(
      () => quadrantCountBadge(host, 'Schedule') === '6',
      'hideDone did not shrink Schedule count to open items',
    );
    const section = sectionOf(host, 'Schedule');
    expect(section.textContent).not.toContain('Done q2');
    expect(showMoreButton(section)?.textContent?.trim()).toBe('+1 more');
    await unmount(mounted);
  });

  it('move-select still works on a visible card while another quadrant is capped', async () => {
    await seedCapItems();
    const mounted = await mountMatrix();
    const { host } = mounted;
    await waitUntil(() => moveToQuadrantSelects(host).length >= 6, 'move selects did not render');
    const card = moveToQuadrantSelects(host).find((s) =>
      s.closest('.card')?.textContent?.match(/Q1 task \d+/),
    );
    expect(card).toBeDefined();
    const title = card!.closest('.card')!.textContent!.match(/Q1 task \d+/)![0];
    await editSelect(card!, 'q2');
    expect(setPriority).toHaveBeenCalledTimes(1);
    expect(vi.mocked(setPriority).mock.calls[0][0].title).toBe(title);
    await waitUntil(
      () => quadrantCardCount(host, title, 'Schedule'),
      'card did not move while capped',
    );
    await unmount(mounted);
  });
});

describe('MatrixView sort and due labels (#181)', () => {
  const TODAY = new Date(2026, 0, 15, 12);
  const k = (n: number) =>
    formatISODate(new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate() + n));

  type TaskOpts = Omit<Parameters<typeof createItem>[0], 'kind'> & { updatedAt?: number };
  function task(title: string, o: TaskOpts = {}) {
    const { updatedAt, ...rest } = o;
    return {
      ...createItem({ kind: 'task', title, importance: 'high', urgency: 'high', ...rest }),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  }

  async function mountSeeded(items: ReturnType<typeof task>[]) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(TODAY);
    await itemRepo.replaceAll(items);
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, matrixHideDone: true });
    const m = await mountMatrix();
    await waitUntil(() => sortEl(m.host)?.value === 'priority', 'sort control did not render');
    return m;
  }

  const sortEl = (h: HTMLElement) =>
    h.querySelector<HTMLSelectElement>('select[aria-label="Sort matrix items"]')!;
  const cardEl = (h: HTMLElement, title: string) => {
    const s = [...h.querySelectorAll('span')].find((x) => x.textContent?.trim() === title);
    return s!.closest('div.rounded-lg') as HTMLElement;
  };
  const cardText = (h: HTMLElement, t: string) => cardEl(h, t).textContent ?? '';
  const q1Titles = (h: HTMLElement) =>
    [
      ...(h.querySelectorAll('h2').item(0)!.closest('.card') as HTMLElement).querySelectorAll(
        'span',
      ),
    ]
      .map((s) => s.textContent?.trim() ?? '')
      .filter(
        (t) =>
          /^(Overdue|Today|Future|Undated|Recur|StartOnly|Item|Recent|Fresh|Stale)/.test(t) &&
          t.length <= 20,
      );

  it('defaults to Priority: options present, priorityScore then updatedAt order unchanged', async () => {
    const m = await mountSeeded([
      task('Overdue -3', { dueAt: k(-3), updatedAt: 100 }),
      task('Today task', { dueAt: k(0), updatedAt: 200 }),
      task('Future +3', { dueAt: k(3), updatedAt: 300 }),
      task('Undated task', { updatedAt: 400 }),
      task('Low task', { importance: 'low', urgency: 'low', updatedAt: 999 }),
    ]);
    try {
      expect([...sortEl(m.host).options].map((o) => [o.value, o.textContent])).toEqual([
        ['priority', 'Priority'],
        ['due', 'Due date'],
        ['updated', 'Recently updated'],
      ]);
      expect(q1Titles(m.host)).toEqual(['Undated task', 'Future +3', 'Today task', 'Overdue -3']);
      // Lower priorityScore trails in Q4 despite the newest updatedAt.
      expect(quadrantCountBadge(m.host, 'Eliminate')).toBe('1');
    } finally {
      await unmount(m);
    }
  });

  it('Due date sorts overdue-first ascending, undated last', async () => {
    const m = await mountSeeded([
      task('Overdue -3', { dueAt: k(-3), updatedAt: 100 }),
      task('Future +3', { dueAt: k(3), updatedAt: 300 }),
      task('Today task', { dueAt: k(0), updatedAt: 200 }),
      task('Undated task', { updatedAt: 400 }),
    ]);
    try {
      await editSelect(sortEl(m.host), 'due');
      await waitUntil(
        () => q1Titles(m.host).join('|') === 'Overdue -3|Today task|Future +3|Undated task',
        'due-date order mismatch',
      );
    } finally {
      await unmount(m);
    }
  });

  it('Recently updated sorts by updatedAt desc', async () => {
    const m = await mountSeeded([
      task('Stale task', { updatedAt: 100 }),
      task('Fresh task', { updatedAt: 900 }),
      task('Recent task', { updatedAt: 500 }),
    ]);
    try {
      await editSelect(sortEl(m.host), 'updated');
      await waitUntil(
        () => q1Titles(m.host).join('|') === 'Fresh task|Recent task|Stale task',
        'recently-updated order mismatch',
      );
    } finally {
      await unmount(m);
    }
  });

  it('due labels: overdue flagged (rose), today, in Nd, start fallback; undated none', async () => {
    const m = await mountSeeded([
      task('Overdue -3', { dueAt: k(-3) }),
      task('Today task', { dueAt: k(0) }),
      task('Future +3', { dueAt: k(3) }),
      task('StartOnly task', { start: k(2) }),
      task('Undated task', { dueAt: null }),
    ]);
    try {
      await waitUntil(
        () => (m.host.textContent ?? '').includes('Overdue -3'),
        'due-label seed did not render',
      );
      expect(cardText(m.host, 'Overdue -3')).toContain('Jan 12 · 3 days overdue');
      expect(cardText(m.host, 'Today task')).toContain('Jan 15 · Today');
      expect(cardText(m.host, 'Future +3')).toContain('Jan 18 · in 3 days');
      expect(cardText(m.host, 'StartOnly task')).toContain('Jan 17 · in 2 days');
      expect(cardText(m.host, 'Undated task')).not.toMatch(/·\s*(overdue|Today|in \d+ days)/);
      expect(cardEl(m.host, 'Overdue -3').querySelector('.text-rose-600')).not.toBeNull();
      expect(cardEl(m.host, 'Future +3').querySelector('.text-rose-600')).toBeNull();
    } finally {
      await unmount(m);
    }
  });

  it('recurring items use next occurrence for label and due-date sort', async () => {
    const m = await mountSeeded([
      task('Recur task', {
        start: k(-7),
        updatedAt: 300,
        recurrence: { freq: 'weekly', interval: 1, weekStartsOn: 1, exceptions: [], overrides: {} },
      }),
      task('Today task', { dueAt: k(0), updatedAt: 200 }),
      task('Future +9', { dueAt: k(9), updatedAt: 100 }),
    ]);
    try {
      expect(cardText(m.host, 'Recur task')).toContain('Jan 15 · Today');
      await editSelect(sortEl(m.host), 'due');
      await waitUntil(
        () => q1Titles(m.host).join('|') === 'Recur task|Today task|Future +9',
        'recurring due-date order mismatch',
      );
    } finally {
      await unmount(m);
    }
  });

  it('due-date sort composes with #176 cap: sorted first 5 shown, +2 more', async () => {
    const m = await mountSeeded(
      Array.from({ length: 7 }, (_, i) =>
        task(`Item ${i + 1}`, { dueAt: k(7 - i), updatedAt: 1000 - i }),
      ),
    );
    try {
      await editSelect(sortEl(m.host), 'due');
      const section = m.host.querySelectorAll('h2').item(0)!.closest('.card') as HTMLElement;
      await waitUntil(
        () =>
          [...section.querySelectorAll('button')].some((b) => b.textContent?.trim() === '+2 more'),
        'cap did not render under due-date sort',
      );
      expect(q1Titles(m.host)).toEqual(['Item 7', 'Item 6', 'Item 5', 'Item 4', 'Item 3']);
      expect(section.textContent).not.toContain('Item 1');
    } finally {
      await unmount(m);
    }
  });
});
