// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { HabitsView } from './HabitsView';
import { db } from '@/db/schema';
import { itemRepo, settingsRepo } from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import { expandOccurrences } from '@/domain/recurrence';
import {
  addDays,
  endOfDay,
  formatISODate,
  parseLocalDate,
  startOfDay,
  startOfWeek,
  todayKey,
} from '@/lib/date';
import { useUiStore } from '@/store/useUiStore';
import { DEFAULT_SETTINGS } from '@/types/settings';

const DAYS = 12 * 7;

let habitSeq = 0;

interface Mounted {
  host: HTMLElement;
  root: Root;
  title: string;
}

async function mountHabits(weekStartsOn: 0 | 1 | null): Promise<Mounted> {
  const title = `Stretch ${++habitSeq}`;
  await itemRepo.create(createItem({ kind: 'habit', title, start: todayKey() }));
  return mountHabitsAt(title, weekStartsOn);
}
async function mountHabitsAt(title: string, weekStartsOn: 0 | 1 | null = 1): Promise<Mounted> {
  if (weekStartsOn === null) {
    await settingsRepo.remove('app');
  } else {
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<HabitsView />);
  });
  await waitForSettingApplied(host, weekStartsOn ?? DEFAULT_SETTINGS.weekStartsOn);
  await waitForHeatmap(host, title);
  return { host, root, title };
}

/**
 * The items store is shared across mounts and keeps the last snapshot after the final
 * listener unsubscribes. Wait for the grid labelled with this mount's unique habit so a
 * preceding test's snapshot can never be asserted against.
 */
async function waitForHeatmap(host: HTMLElement, title: string): Promise<HTMLElement> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const grid = host.querySelector<HTMLElement>(
      `[role="group"][aria-label="${title} completion heatmap"]`,
    );
    if (grid?.children.length === DAYS) return grid;
  }
  throw new Error(`heatmap for ${title} never rendered`);
}

/** The setting is read through a Dexie live query, so the render lands asynchronously. */
async function waitForSettingApplied(host: HTMLElement, weekStartsOn: 0 | 1): Promise<void> {
  const expected = weekStartsOn === 0 ? 'Sun' : 'Mon';
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (weekdayHeader(host)[0] === expected) return;
  }
  throw new Error(`habits did not apply weekStartsOn=${weekStartsOn}`);
}

async function unmount({ host, root }: Pick<Mounted, 'host' | 'root'>): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

function weekdayHeader(host: HTMLElement): string[] {
  const header = host.querySelector<HTMLElement>('div.grid-rows-7:not([role])');
  return header ? Array.from(header.children).map((el) => el.textContent ?? '') : [];
}

function heatmapDayKeys(host: HTMLElement): string[] {
  const grid = host.querySelector<HTMLElement>('[role="group"]');
  return grid
    ? Array.from(grid.children).map((el) => (el.getAttribute('title') ?? '').split(':')[0])
    : [];
}

beforeEach(async () => {
  await db.items.clear();
  await db.settings.clear();
  useUiStore.getState().closeEditor();
});

afterAll(async () => {
  await db.delete();
});

async function waitForMarkToday(host: HTMLElement, label: string): Promise<HTMLButtonElement> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (button) return button;
  }
  throw new Error(`mark-today never became ${label}`);
}

async function waitForAriaLabel(host: HTMLElement, prefix: string): Promise<HTMLButtonElement> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label^="${prefix}"]`);
    if (button) return button;
  }
  throw new Error(`button ${prefix} never appeared`);
}

function heatmapCell(host: HTMLElement, title: string, key: string): HTMLElement | undefined {
  const grid = host.querySelector<HTMLElement>(
    `[role="group"][aria-label="${title} completion heatmap"]`,
  );
  return Array.from(grid?.children ?? []).find((el) =>
    (el.getAttribute('title') ?? '').startsWith(`${key}:`),
  ) as HTMLElement | undefined;
}

describe('HabitsView mark today', () => {
  it('disables the toggle with an explanatory label on a non-scheduled day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      // Tuesday 2026-07-21 for a habit scheduled only on Mondays (from Mon 2026-07-20).
      vi.setSystemTime(new Date('2026-07-21T12:00:00'));
      const title = `Stretch ${++habitSeq}`;
      const base = createItem({ kind: 'habit', title, start: '2026-07-20' });
      await itemRepo.create({
        ...base,
        recurrence: { ...base.recurrence!, freq: 'weekly', byWeekday: [1] },
      });
      await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn: 1 });
      await act(async () => {
        root.render(<HabitsView />);
      });
      await waitForHeatmap(host, title);

      const button = host.querySelector<HTMLButtonElement>(
        'button[aria-label^="Not scheduled today"]',
      );
      expect(button).not.toBeNull();
      expect(button!.disabled).toBe(true);
      expect(host.textContent).toContain('Not scheduled today');

      await act(async () => {
        button!.click();
      });

      const stored = (await db.items.toArray())[0];
      expect(stored.occurrences).toEqual({});
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      vi.useRealTimers();
    }
  });

  it('exposes aria-pressed and updates after toggling', async () => {
    const mounted = await mountHabits(1);

    const before = await waitForMarkToday(mounted.host, 'Complete today');
    expect(before.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      before.click();
    });

    const after = await waitForMarkToday(mounted.host, 'Undo today');
    expect(after.getAttribute('aria-pressed')).toBe('true');
    await unmount(mounted);
  });
});

describe('HabitsView midnight rollover (#131)', () => {
  it('rolls the today toggle, streak and backfill window to the new day without remount', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-21T23:59:00'));
      const title = `Stretch ${++habitSeq}`;
      await itemRepo.create({
        ...createItem({ kind: 'habit', title, start: '2026-07-20' }),
        occurrences: {
          '2026-07-20': { status: 'done', completedAt: Date.parse('2026-07-20T09:00:00') },
          '2026-07-21': { status: 'done', completedAt: Date.parse('2026-07-21T09:00:00') },
        },
      });
      const m = await mountHabitsAt(title);
      try {
        const before = await waitForMarkToday(m.host, 'Undo today');
        expect(m.host.textContent).toContain('2 day streak');
        expect(before.getAttribute('aria-pressed')).toBe('true');
        vi.setSystemTime(new Date('2026-07-22T00:01:00'));
        await act(async () => document.dispatchEvent(new Event('visibilitychange')));
        const after = await waitForMarkToday(m.host, 'Complete today');
        expect(after.disabled).toBe(false);
        expect(after.getAttribute('aria-pressed')).toBe('false');
        expect(m.host.textContent).toContain('2 day streak');
        const grid = await waitForHeatmap(m.host, title);
        const actionable = Array.from(grid.children).filter((el) => el.tagName === 'BUTTON');
        expect(actionable.length).toBeGreaterThan(0);
        const keys = actionable.map((el) => (el.getAttribute('title') ?? '').split(':')[0]);
        expect(keys[0]).toBe('2026-07-20');
        expect(keys.at(-1)).toBe('2026-07-22');
      } finally {
        await unmount(m);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('HabitsView empty heatmap cells', () => {
  it('uses a token that differs from the card surface for empty cells', async () => {
    const mounted = await mountHabits(1);
    const grid = mounted.host.querySelector<HTMLElement>(
      `[role="group"][aria-label="${mounted.title} completion heatmap"]`,
    );
    expect(grid).not.toBeNull();
    const emptyCells = Array.from(grid!.children).filter((el) =>
      (el.getAttribute('title') ?? '').endsWith(': 0'),
    );
    expect(emptyCells).toHaveLength(DAYS);
    for (const cell of emptyCells) {
      expect(cell.classList.contains('bg-border')).toBe(true);
      expect(cell.classList.contains('bg-surface')).toBe(false);
      expect(cell.classList.contains('bg-elevated')).toBe(false);
    }
    await unmount(mounted);
  });
});

function heatmapTable(host: HTMLElement): HTMLTableElement | null {
  return host.querySelector('table');
}

describe('HabitsView heatmap legend and text summary', () => {
  it('renders a visible less-to-more legend matching the grid shades', async () => {
    const mounted = await mountHabits(1);
    const legend = Array.from(mounted.host.querySelectorAll('div')).find(
      (el) => el.textContent?.includes('Less') && el.textContent?.includes('More'),
    );
    expect(legend).toBeDefined();
    expect(legend!.textContent).toContain('Less');
    expect(legend!.textContent).toContain('More');

    const swatches = legend!.querySelectorAll('span[class*="h-3.5"]');
    expect(swatches).toHaveLength(5);
    expect(swatches[0].classList.contains('bg-border')).toBe(true);
    expect(swatches[4].className).toContain('bg-emerald-600');
    await unmount(mounted);
  });

  it('exposes every day as text in an accessible table', async () => {
    const mounted = await mountHabits(1);
    const table = heatmapTable(mounted.host);
    expect(table).not.toBeNull();
    // The wrapper, not the table, is the clipped 1px box: `sr-only` on the table itself would
    // still let its min-content width push the document scroll width past the viewport.
    const wrapper = table!.parentElement;
    expect(wrapper?.className).toContain('sr-only');
    expect(wrapper?.className).toContain('overflow-hidden');
    expect(table!.querySelector('caption')?.textContent).toContain('Stretch');

    expect(table!.querySelectorAll('thead th')).toHaveLength(DAYS / 7 + 1);
    const rows = table!.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(7);
    expect(Array.from(rows).map((row) => row.querySelector('th')?.textContent)).toEqual([
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ]);

    const cells = Array.from(table!.querySelectorAll('tbody td'));
    expect(cells).toHaveLength(DAYS);
    expect(cells.every((cell) => cell.textContent === '0')).toBe(true);
    await unmount(mounted);
  });

  it('reports completed occurrences in the table, not just as colour', async () => {
    const mounted = await mountHabits(1);
    const complete = await waitForMarkToday(mounted.host, 'Complete today');
    await act(async () => {
      complete.click();
    });

    let ones = 0;
    for (let attempt = 0; attempt < 200; attempt++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      const cells = Array.from(mounted.host.querySelectorAll('table tbody td'));
      ones = cells.filter((cell) => cell.textContent === '1').length;
      if (ones === 1) break;
    }
    expect(ones).toBe(1);
    await unmount(mounted);
  });
});

describe('HabitsView due-today progress', () => {
  it('shows due-today progress in the header', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      // Tuesday 2026-07-21; weekly habit is Monday-only.
      vi.setSystemTime(new Date('2026-07-21T12:00:00'));
      const doneTitle = `Stretch ${++habitSeq}`;
      const openTitle = `Stretch ${++habitSeq}`;
      const mondayTitle = `Stretch ${++habitSeq}`;
      const monday = createItem({ kind: 'habit', title: mondayTitle, start: '2026-07-20' });
      await itemRepo.create({
        ...createItem({ kind: 'habit', title: doneTitle, start: '2026-07-21' }),
        occurrences: { '2026-07-21': { status: 'done', completedAt: Date.now() } },
      });
      await itemRepo.create(createItem({ kind: 'habit', title: openTitle, start: '2026-07-21' }));
      await itemRepo.create({
        ...monday,
        recurrence: { ...monday.recurrence!, freq: 'weekly', byWeekday: [1] },
      });
      await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn: 1 });
      await act(async () => {
        root.render(<HabitsView />);
      });
      await waitForHeatmap(host, mondayTitle);
      expect(host.textContent).toContain('1/2 done today');
      expect(
        host.querySelector<HTMLButtonElement>(
          `button[aria-label="Not scheduled today: ${mondayTitle}"]`,
        )?.disabled,
      ).toBe(true);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      vi.useRealTimers();
    }
  });
});

describe('HabitsView heatmap backfill', () => {
  it('backfills a missed day from the heatmap, updates streak, and re-click undoes only that day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      vi.setSystemTime(new Date('2026-07-22T12:00:00'));
      const title = `Stretch ${++habitSeq}`;
      await itemRepo.create({
        ...createItem({ kind: 'habit', title, start: '2026-07-20' }),
        occurrences: { '2026-07-20': { status: 'done', completedAt: 1 } },
      });
      await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn: 1 });
      await act(async () => {
        root.render(<HabitsView />);
      });
      await waitForHeatmap(host, title);

      const complete = await waitForAriaLabel(host, 'Complete 2026-07-21');
      expect(complete.getAttribute('aria-pressed')).toBe('false');
      expect(heatmapCell(host, title, '2026-07-23')?.tagName).toBe('DIV');
      await act(async () => {
        complete.click();
      });
      const undo = await waitForAriaLabel(host, 'Undo 2026-07-21');
      expect(undo.getAttribute('aria-pressed')).toBe('true');

      let stored = (await db.items.toArray())[0];
      expect(stored.occurrences['2026-07-21']?.status).toBe('done');

      await act(async () => {
        undo.click();
      });
      await waitForAriaLabel(host, 'Complete 2026-07-21');
      stored = (await db.items.toArray())[0];
      expect(stored.occurrences['2026-07-21']?.status).not.toBe('done');
      expect(stored.occurrences['2026-07-20']?.status).toBe('done');
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      vi.useRealTimers();
    }
  });

  it('keeps future, non-scheduled, and older-than-7-days cells non-interactive', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      vi.setSystemTime(new Date('2026-07-21T12:00:00'));
      const title = `Stretch ${++habitSeq}`;
      const base = createItem({ kind: 'habit', title, start: '2026-07-06' });
      await itemRepo.create({
        ...base,
        recurrence: { ...base.recurrence!, freq: 'weekly', byWeekday: [1] },
      });
      await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn: 1 });
      await act(async () => {
        root.render(<HabitsView />);
      });
      await waitForHeatmap(host, title);

      expect(heatmapCell(host, title, '2026-07-20')?.tagName).toBe('BUTTON');
      expect(host.querySelector(`button[aria-label^="Complete 2026-07-20"]`)).not.toBeNull();
      for (const key of ['2026-07-13', '2026-07-21', '2026-07-18', '2026-07-26']) {
        expect(heatmapCell(host, title, key)?.tagName).toBe('DIV');
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      vi.useRealTimers();
    }
  });
});

describe('HabitsView weekStartsOn', () => {
  it('renders a Sunday-first heatmap when weekStartsOn is 0', async () => {
    const mounted = await mountHabits(0);
    expect(weekdayHeader(mounted.host)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    const days = heatmapDayKeys(mounted.host);
    expect(days).toHaveLength(DAYS);
    expect(parseLocalDate(days[0])!.getDay()).toBe(0);
    await unmount(mounted);
  });

  it('renders a Monday-first heatmap when weekStartsOn is 1', async () => {
    const mounted = await mountHabits(1);
    expect(weekdayHeader(mounted.host)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    const days = heatmapDayKeys(mounted.host);
    expect(days).toHaveLength(DAYS);
    expect(parseLocalDate(days[0])!.getDay()).toBe(1);
    await unmount(mounted);
  });

  it('falls back to Monday when no setting is stored', async () => {
    const mounted = await mountHabits(null);
    expect(weekdayHeader(mounted.host)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(parseLocalDate(heatmapDayKeys(mounted.host)[0])!.getDay()).toBe(1);
    await unmount(mounted);
  });

  it('creates a new habit that expands daily for the coming week', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<HabitsView />);
    });

    const button = Array.from(host.querySelectorAll('button')).find((el) =>
      el.textContent?.includes('New habit'),
    );
    expect(button).toBeDefined();
    await act(async () => {
      button!.click();
    });

    const draft = useUiStore.getState().editor.item;
    expect(draft?.kind).toBe('habit');
    expect(draft?.recurrence?.freq).toBe('daily');
    const occurrences = expandOccurrences(
      draft!,
      startOfDay(new Date()),
      endOfDay(addDays(new Date(), 6)),
    );
    expect(occurrences).toHaveLength(7);

    await unmount({ host, root });
  });

  it('anchors the window start to the configured week start for both settings', async () => {
    for (const weekStartsOn of [0, 1] as const) {
      const mounted = await mountHabits(weekStartsOn);
      const days = heatmapDayKeys(mounted.host);
      const expectedStart = addDays(startOfWeek(new Date(), weekStartsOn), -(DAYS / 7 - 1) * 7);
      expect(days[0]).toBe(formatISODate(expectedStart));
      expect(days).toContain(todayKey());
      expect(days[DAYS - 1] >= todayKey()).toBe(true);
      await unmount(mounted);
    }
  });
});

describe('HabitsView rest (#165)', () => {
  it('renders rested cells distinctly; Rest today adds today to exceptions', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      vi.setSystemTime(new Date('2026-07-22T12:00:00'));
      const restedTitle = `Stretch ${++habitSeq}`;
      const todayTitle = `Stretch ${++habitSeq}`;
      const base = createItem({ kind: 'habit', title: restedTitle, start: '2026-07-20' });
      await itemRepo.create({
        ...base,
        recurrence: { ...base.recurrence!, exceptions: ['2026-07-21'] },
        occurrences: { '2026-07-20': { status: 'done', completedAt: 1 } },
      });
      await itemRepo.create(createItem({ kind: 'habit', title: todayTitle, start: '2026-07-20' }));
      await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn: 1 });
      await act(async () => {
        root.render(<HabitsView />);
      });
      await waitForHeatmap(host, restedTitle);
      const cell = heatmapCell(host, restedTitle, '2026-07-21');
      expect(cell?.tagName).toBe('DIV');
      expect(cell?.className).toContain('bg-amber-200');
      expect(cell?.getAttribute('title')).toBe('2026-07-21: rested');
      const grid = host.querySelector(
        `[role="group"][aria-label="${restedTitle} completion heatmap"]`,
      );
      expect(grid?.querySelector(`button[aria-label^="Complete 2026-07-21"]`)).toBeNull();
      const missed = heatmapCell(host, restedTitle, '2026-07-22');
      expect(missed?.tagName).toBe('BUTTON');
      expect(missed?.className).toContain('bg-border');
      expect(host.textContent).toContain('Rested (planned)');
      const rest = await waitForAriaLabel(host, `Rest ${todayTitle} for today`);
      await act(async () => {
        rest.click();
      });
      await waitForAriaLabel(host, `Rested today: ${todayTitle}`);
      const stored = (await db.items.toArray()).find((i) => i.title === todayTitle);
      expect(stored?.recurrence?.exceptions).toContain('2026-07-22');
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      vi.useRealTimers();
    }
  });
});

describe('HabitsView count habits (#70 Part B)', () => {
  it('shows 2/3, partial heatmap, tap-to-done transforms, reset returns 0/3, backfill increments', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      vi.setSystemTime(new Date('2026-07-22T12:00:00'));
      const title = `Yoga ${++habitSeq}`;
      const base = createItem({ kind: 'habit', title, start: '2026-07-20' });
      (base.data as { target: { count: number; per: 'day' } }).target = { count: 3, per: 'day' };
      await itemRepo.create({
        ...base,
        occurrences: {
          '2026-07-21': { status: 'doing', completedAt: null, count: 1 },
          '2026-07-22': { status: 'doing', completedAt: null, count: 2 },
        },
      });
      await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn: 1 });
      await act(async () => {
        root.render(<HabitsView />);
      });
      await waitForHeatmap(host, title);
      expect(host.textContent).toContain('2/3');
      const partial = heatmapCell(host, title, '2026-07-21');
      expect(partial?.className).toContain('opacity-60');
      expect(partial?.tagName).toBe('BUTTON');
      expect(partial?.getAttribute('aria-label')).toContain('1 of 3 done');
      const todayBtn = host.querySelector<HTMLButtonElement>(
        `button[aria-label^="${title}, 2 of 3"]`,
      );
      expect(todayBtn?.getAttribute('aria-label')).toContain('tap to increment');
      await act(async () => todayBtn!.click());
      await waitForAriaLabel(host, 'Reset 3/3');
      expect(
        host
          .querySelector(`button[aria-label^="Reset 3/3: ${title}"]`)
          ?.getAttribute('aria-pressed'),
      ).toBe('true');
      await act(async () =>
        host.querySelector<HTMLButtonElement>(`button[aria-label^="Reset 3/3: ${title}"]`)!.click(),
      );
      await waitForAriaLabel(host, `${title}, 0 of 3`);
      const cell = heatmapCell(host, title, '2026-07-21');
      await act(async () => (cell as HTMLButtonElement).click());
      for (let i = 0; i < 200; i++) {
        await act(async () => new Promise((r) => setTimeout(r, 5)));
        if (heatmapCell(host, title, '2026-07-21')?.getAttribute('aria-label')?.includes('2 of 3'))
          break;
      }
      expect(heatmapCell(host, title, '2026-07-21')?.getAttribute('aria-label')).toContain(
        '2 of 3 done',
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      vi.useRealTimers();
    }
  });
});
