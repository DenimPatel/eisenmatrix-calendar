// @vitest-environment jsdom
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { GoalsView } from './GoalsView';
import { db } from '@/db/schema';
import { createItem } from '@/domain/itemFactory';
import { useUiStore } from '@/store/useUiStore';
import type { GoalItem } from '@/types';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function goal(title: string, current: number, target: number, dueAt?: string | null): GoalItem {
  const item = createItem({ kind: 'goal', title, dueAt: dueAt ?? null });
  if (item.kind !== 'goal') throw new Error('expected a goal');
  item.data = { metric: { type: 'numeric', current, target }, horizon: 'month' };
  return item;
}

async function mount(element: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(element);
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

async function waitForText(host: HTMLElement, text: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (host.textContent?.includes(text)) return;
  }
  throw new Error(`view never rendered "${text}"`);
}

beforeEach(async () => {
  await db.items.clear();
  await db.settings.clear();
  useUiStore.getState().closeEditor();
  useUiStore.setState({ toasts: [], undoStack: [] });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

afterAll(async () => {
  await db.delete();
});

describe('GoalsView progress semantics', () => {
  it('exposes each goal ring as a named progressbar with its value', async () => {
    await db.items.bulkPut([goal('Ship v1', 3, 4)]);
    const mounted = await mount(<GoalsView />);

    await waitForText(mounted.host, '3/4');

    const bar = mounted.host.querySelector('[role="progressbar"]');
    expect(bar).not.toBeNull();
    expect(bar!.getAttribute('aria-valuenow')).toBe('75');
    expect(bar!.getAttribute('aria-label')).toBe('Ship v1 progress: 75%');

    await mounted.unmount();
  });
});

function labelledButton(host: HTMLElement, label: string): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
}

function labelledInput(host: HTMLElement, label: string): HTMLInputElement {
  return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
}

async function clickLabelled(host: HTMLElement, label: string) {
  await act(async () => labelledButton(host, label).click());
}

async function setLabelledInput(host: HTMLElement, label: string, value: string) {
  const input = labelledInput(host, label);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function storedCurrent(id: string) {
  const stored = await db.items.get(id);
  return stored?.kind === 'goal' ? stored.data.metric.current : undefined;
}

async function waitForStoredCurrent(id: string, expected: number) {
  for (let i = 0; i < 200 && (await storedCurrent(id)) !== expected; i++)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
  if ((await storedCurrent(id)) !== expected)
    throw new Error(`stored current never became ${expected}`);
}

describe('GoalsView numeric quick-log (#172)', () => {
  async function setup(current: number, target: number) {
    const seed = goal('Save money', current, target);
    await db.items.bulkPut([seed]);
    const mounted = await mount(<GoalsView />);
    await waitForText(mounted.host, `${current}/${target}`);
    return { seed, mounted };
  }

  it('persists +/- by 1 and updates ring, bar and label immediately', async () => {
    const { seed, mounted } = await setup(3, 4);
    await clickLabelled(mounted.host, 'Increase Save money progress by 1');
    await waitForStoredCurrent(seed.id, 4);
    await waitForText(mounted.host, '4/4');
    expect(labelledInput(mounted.host, 'Set Save money current progress').value).toBe('4');
    const ring = mounted.host.querySelector('[role="progressbar"]')!;
    expect(ring.getAttribute('aria-valuenow')).toBe('100');
    expect(ring.getAttribute('aria-label')).toBe('Save money progress: 100%');
    const fill = mounted.host.querySelector<HTMLElement>('[data-goal-bar-fill]');
    expect(fill?.style.width).toBe('100%');
    await clickLabelled(mounted.host, 'Decrease Save money progress by 1');
    await waitForStoredCurrent(seed.id, 3);
    await waitForText(mounted.host, '3/4');
    expect(ring.getAttribute('aria-valuenow')).toBe('75');
    await mounted.unmount();
  });

  it('set input persists metric.current and clamps negative values to 0', async () => {
    const { seed, mounted } = await setup(3, 1000);
    const ring = mounted.host.querySelector('[role="progressbar"]')!;
    await setLabelledInput(mounted.host, 'Set Save money current progress', '450');
    await waitForStoredCurrent(seed.id, 450);
    await waitForText(mounted.host, '450/1000');
    expect(ring.getAttribute('aria-valuenow')).toBe('45');
    await setLabelledInput(mounted.host, 'Set Save money current progress', '-5');
    await clickLabelled(mounted.host, 'Set Save money progress');
    await waitForStoredCurrent(seed.id, 0);
    await waitForText(mounted.host, '0/1000');
    expect(labelledInput(mounted.host, 'Set Save money current progress').value).toBe('0');
    expect(ring.getAttribute('aria-valuenow')).toBe('0');
    await mounted.unmount();
  });

  it('clamps decrease at zero; repeated logs do not flood history', async () => {
    const { seed, mounted } = await setup(0, 100);
    await clickLabelled(mounted.host, 'Decrease Save money progress by 1');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(await storedCurrent(seed.id)).toBe(0);
    for (let next = 1; next <= 6; next++) {
      await clickLabelled(mounted.host, 'Increase Save money progress by 1');
      await waitForStoredCurrent(seed.id, next);
    }
    expect((await db.items.get(seed.id))?.history).toHaveLength(0);
    expect(useUiStore.getState().toasts).toEqual([]);
    await mounted.unmount();
  });
});

describe('GoalsView milestones (#170)', () => {
  async function setup() {
    const g = goal('Write book', 0, 1);
    g.data = { metric: { type: 'checklist' }, horizon: 'month' };
    const child = createItem({
      kind: 'task',
      title: 'Draft outline',
      parentId: g.id,
      dueAt: '2026-02-03',
    });
    const done = createItem({
      kind: 'task',
      title: 'Publish draft',
      parentId: g.id,
      status: 'done',
    });
    const archived = createItem({ kind: 'task', title: 'Old milestone', parentId: g.id });
    archived.archivedAt = Date.now();
    await db.items.bulkPut([g, child, done, archived]);
    const mounted = await mount(<GoalsView />);
    await waitForText(mounted.host, 'Draft outline');
    return { child, mounted };
  }

  it('shows due date, excludes archived, title opens child editor', async () => {
    const { child, mounted } = await setup();
    expect(mounted.host.textContent).toContain('2026-02-03');
    expect(mounted.host.textContent).toContain('1/2');
    expect(mounted.host.textContent).not.toContain('Old milestone');
    const btn = [...mounted.host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Draft outline',
    )!;
    await act(async () => btn.click());
    const editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.id).toBe(child.id);
    await mounted.unmount();
  });

  it('remove deletes via undoable deleteItem', async () => {
    const { child, mounted } = await setup();
    await clickLabelled(mounted.host, 'Remove milestone Draft outline');
    for (let i = 0; i < 200 && (await db.items.get(child.id)); i++)
      await act(async () => new Promise((r) => setTimeout(r, 5)));
    expect(await db.items.get(child.id)).toBeUndefined();
    expect(useUiStore.getState().undoStack.length).toBeGreaterThan(0);
    await mounted.unmount();
  });
});

describe('GoalsView deadline countdown (#175)', () => {
  it('shows Xd left / Due today / Xd overdue from dueAt, nothing without', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 15, 12));
    await db.items.bulkPut([
      goal('Exam', 0, 10, '2026-01-27'),
      goal('Today goal', 0, 10, '2026-01-15T09:00'),
      goal('Late goal', 0, 10, '2026-01-12'),
      goal('No date goal', 0, 10),
    ]);
    const mounted = await mount(<GoalsView />);
    await waitForText(mounted.host, '12d left');
    expect(mounted.host.textContent).toContain('Due today');
    expect(mounted.host.textContent).toContain('3d overdue');
    const badges = [...mounted.host.querySelectorAll('span')].map((s) => s.textContent);
    expect(badges.filter((t) => t?.endsWith('d left'))).toHaveLength(1);
    expect(badges.filter((t) => t === 'Due today')).toHaveLength(1);
    expect(badges.filter((t) => t?.endsWith('d overdue'))).toHaveLength(1);
    await mounted.unmount();
  });
});

describe('GoalsView completed goals (#178)', () => {
  function binaryGoal(title: string, done = false): GoalItem {
    const item = createItem({ kind: 'goal', title, status: done ? 'done' : 'todo' });
    if (item.kind !== 'goal') throw new Error('expected a goal');
    item.data = { metric: { type: 'binary' }, horizon: 'month' };
    if (done) item.completedAt = Date.now();
    return item;
  }

  async function waitForStoredStatus(id: string, status: string) {
    for (let i = 0; i < 200 && (await db.items.get(id))?.status !== status; i++)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    if ((await db.items.get(id))?.status !== status)
      throw new Error(`stored status never became ${status}`);
  }

  const completedCards = (host: HTMLElement) => host.querySelectorAll('[data-goal-completed]');
  const headingBadgeTexts = (host: HTMLElement) =>
    [...labelledButton(host, 'Completed goals').parentElement!.querySelectorAll('span')].map(
      (s) => s.textContent,
    );

  it('binary Complete/Undo persists status, regroups, one toast per action', async () => {
    const g = binaryGoal('Run marathon');
    const archived = binaryGoal('Old race', true);
    archived.archivedAt = Date.now();
    await db.items.bulkPut([g, archived]);
    const mounted = await mount(<GoalsView />);
    await waitForText(mounted.host, '1 active');
    expect(mounted.host.textContent).not.toContain('Old race');
    expect(useUiStore.getState().toasts).toEqual([]);

    await clickLabelled(mounted.host, 'Complete Run marathon');
    await waitForStoredStatus(g.id, 'done');
    await waitForText(mounted.host, '0 active');
    expect((await db.items.get(g.id))?.completedAt).toBeGreaterThan(0);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual([
      'Completed “Run marathon”',
    ]);
    const heading = labelledButton(mounted.host, 'Completed goals');
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(headingBadgeTexts(mounted.host)).toContain('1');
    expect(completedCards(mounted.host)).toHaveLength(1);
    expect(completedCards(mounted.host)[0].classList.contains('hidden')).toBe(true);
    expect(completedCards(mounted.host)[0].textContent).toContain('Completed');

    await clickLabelled(mounted.host, 'Completed goals');
    expect(labelledButton(mounted.host, 'Completed goals').getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(completedCards(mounted.host)[0].classList.contains('hidden')).toBe(false);

    await clickLabelled(mounted.host, 'Undo Run marathon');
    await waitForStoredStatus(g.id, 'todo');
    await waitForText(mounted.host, '1 active');
    expect((await db.items.get(g.id))?.completedAt).toBeNull();
    expect(completedCards(mounted.host)).toHaveLength(0);
    expect(mounted.host.querySelector('button[aria-label="Completed goals"]')).toBeNull();
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual([
      'Completed “Run marathon”',
      'Reopened “Run marathon”',
    ]);
    await mounted.unmount();
  });

  it('100% numeric lands in Completed; toast only on crossing write, not on load', async () => {
    await db.items.bulkPut([goal('Already saved', 4, 4), goal('Save money', 3, 4)]);
    const mounted = await mount(<GoalsView />);
    await waitForText(mounted.host, '4/4');
    expect(useUiStore.getState().toasts).toEqual([]);
    expect(completedCards(mounted.host)).toHaveLength(1);
    expect(headingBadgeTexts(mounted.host)).toContain('1');

    await clickLabelled(mounted.host, 'Increase Save money progress by 1');
    await waitForText(mounted.host, '0 active');
    expect(useUiStore.getState().toasts.map((t) => [t.message, t.tone])).toEqual([
      ['Completed “Save money”', 'success'],
    ]);
    expect(completedCards(mounted.host)).toHaveLength(2);
    expect(headingBadgeTexts(mounted.host)).toContain('2');
    await mounted.unmount();
  });

  it('checking the last milestone lands a checklist goal in Completed', async () => {
    const g = goal('Write book', 0, 1);
    g.data = { metric: { type: 'checklist' }, horizon: 'month' };
    const last = createItem({ kind: 'task', title: 'Draft outline', parentId: g.id });
    const doneChild = createItem({
      kind: 'task',
      title: 'Publish draft',
      parentId: g.id,
      status: 'done',
    });
    const archived = createItem({ kind: 'task', title: 'Old milestone', parentId: g.id });
    archived.archivedAt = Date.now();
    await db.items.bulkPut([g, last, doneChild, archived]);
    const mounted = await mount(<GoalsView />);
    await waitForText(mounted.host, '1/2');
    expect(mounted.host.querySelector('button[aria-label="Completed goals"]')).toBeNull();

    const btn = [...mounted.host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Draft outline',
    )!;
    const box = btn.parentElement!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => box.click());
    await waitForStoredStatus(last.id, 'done');
    await waitForText(mounted.host, '2/2');
    expect(mounted.host.textContent).not.toContain('Old milestone');
    expect(completedCards(mounted.host)).toHaveLength(1);
    expect(labelledButton(mounted.host, 'Completed goals').getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual([
      'Completed “Draft outline”',
    ]);
    await mounted.unmount();
  });
});
