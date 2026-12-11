// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DndContext } from '@dnd-kit/core';
import { CalendarView } from './CalendarView';
import { itemRepo, settingsRepo } from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import {
  addDays,
  addMonths,
  addWeeks,
  endOfMonthDate,
  formatDisplayDate,
  formatISODate,
  parseLocalDate,
  startOfWeek,
  todayKey,
} from '@/lib/date';
import { expandOccurrences } from '@/domain/recurrence';
import type { AppSettings, Item } from '@/types';
import { DEFAULT_SETTINGS } from '@/types/settings';
import { useUiStore } from '@/store/useUiStore';
import { ITEM_KINDS } from '@/types/item';

vi.mock('@/domain/recurrence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domain/recurrence')>();
  return { ...actual, expandOccurrences: vi.fn(actual.expandOccurrences) };
});

interface Mounted {
  host: HTMLElement;
  root: Root;
}

async function mountCalendar(weekStartsOn: 0 | 1 | null): Promise<Mounted> {
  if (weekStartsOn === null) {
    await settingsRepo.remove('app');
  } else {
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <DndContext>
        <CalendarView />
      </DndContext>,
    );
  });
  await waitForSettingApplied(host, weekStartsOn ?? DEFAULT_SETTINGS.weekStartsOn);
  return { host, root };
}

/** The setting is read through a Dexie live query, so the render lands asynchronously. */
async function waitForSettingApplied(host: HTMLElement, weekStartsOn: 0 | 1): Promise<void> {
  const expected = weekStartsOn === 0 ? 'Sun' : 'Mon';
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (headerLabels(host)[0] === expected) return;
  }
  throw new Error(`calendar did not apply weekStartsOn=${weekStartsOn}`);
}

async function waitForText(host: HTMLElement, text: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (host.textContent?.includes(text)) return;
  }
  throw new Error(`calendar never rendered "${text}"`);
}

async function unmount({ host, root }: Mounted): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

async function switchMode(host: HTMLElement, mode: string): Promise<void> {
  const button = Array.from(host.querySelectorAll('button')).find((el) => el.textContent === mode);
  expect(button).toBeDefined();
  await act(async () => {
    button!.click();
  });
}

function headerLabels(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll('div'))
    .filter(
      (el) =>
        el.children.length === 0 && /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/.test(el.textContent ?? ''),
    )
    .map((el) => el.textContent ?? '');
}

function firstDayKey(host: HTMLElement): string {
  const add = host.querySelector<HTMLElement>('[aria-label^="Add item on "]');
  expect(add).not.toBeNull();
  return add!.getAttribute('aria-label')!.replace('Add item on ', '');
}

describe('CalendarView midnight rollover (#131)', () => {
  const highlightedKey = (host: HTMLElement) =>
    Array.from(host.querySelectorAll<HTMLElement>('button[aria-label^="Select "]'))
      .find((el) => el.querySelector('span')?.className.includes('bg-accent'))
      ?.getAttribute('aria-label')
      ?.replace('Select ', '') ?? null;
  const crossMidnight = async () => {
    vi.setSystemTime(new Date('2026-07-22T00:01:00'));
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  };
  it.each([
    { name: 'follows today in Day mode', over: {}, heading: 'Wednesday, Jul 22, 2026' },
    {
      name: 'keeps a pinned historical Day anchor',
      over: { calendarMode: 'day', calendarAnchor: '2026-07-10' },
      heading: 'Monday, Jul 20, 2026',
    },
  ])('$name across midnight', async ({ over, heading }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-21T23:59:00'));
    let m: Mounted | undefined;
    try {
      await settingsRepo.set('app', { ...DEFAULT_SETTINGS, weekStartsOn: 1, ...over });
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      m = { host, root };
      await act(async () => {
        root.render(
          <DndContext>
            <CalendarView />
          </DndContext>,
        );
      });
      if (over.calendarAnchor) {
        await waitForText(host, 'Tuesday, Jul 21, 2026');
        await act(async () =>
          Array.from(host.querySelectorAll('button'))
            .find((el) => el.getAttribute('aria-label') === 'Previous')!
            .click(),
        );
        expect(host.textContent).toContain('Monday, Jul 20, 2026');
      } else {
        await waitForSettingApplied(host, 1);
        expect(highlightedKey(host)).toBe('2026-07-21');
        await switchMode(host, 'day');
        await waitForText(host, 'Tuesday, Jul 21, 2026');
      }
      await crossMidnight();
      await waitForText(host, heading);
      if (!over.calendarAnchor) {
        await switchMode(host, 'month');
        expect(highlightedKey(host)).toBe('2026-07-22');
        expect(firstDayKey(host)).toBe('2026-06-29');
      }
    } finally {
      if (m) await unmount(m);
      vi.useRealTimers();
    }
  });
});
describe('CalendarView weekStartsOn', () => {
  it('renders a Sunday-first month grid when weekStartsOn is 0', async () => {
    const mounted = await mountCalendar(0);
    expect(headerLabels(mounted.host)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    expect(parseLocalDate(firstDayKey(mounted.host))!.getDay()).toBe(0);
    await unmount(mounted);
  });

  it('renders a Monday-first month grid when weekStartsOn is 1', async () => {
    const mounted = await mountCalendar(1);
    expect(headerLabels(mounted.host)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(parseLocalDate(firstDayKey(mounted.host))!.getDay()).toBe(1);
    await unmount(mounted);
  });

  it('falls back to Monday when no setting is stored', async () => {
    const mounted = await mountCalendar(null);
    expect(headerLabels(mounted.host)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(parseLocalDate(firstDayKey(mounted.host))!.getDay()).toBe(1);
    await unmount(mounted);
  });

  it('aligns the week view interval to the configured week start', async () => {
    for (const weekStartsOn of [0, 1] as const) {
      const mounted = await mountCalendar(weekStartsOn);
      await switchMode(mounted.host, 'week');
      expect(firstDayKey(mounted.host)).toBe(formatISODate(startOfWeek(new Date(), weekStartsOn)));
      expect(parseLocalDate(firstDayKey(mounted.host))!.getDay()).toBe(weekStartsOn);
      await unmount(mounted);
    }
  });
});

async function seedTasksOnToday(count: number): Promise<string[]> {
  const titles = Array.from({ length: count }, (_, index) => `Overflow item ${index + 1}`);
  await itemRepo.replaceAll(
    titles.map((title) => createItem({ kind: 'task', title, start: todayKey() })),
  );
  return titles;
}

function moreControl(host: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((el) =>
    /^\+\d+ more$/.test(el.textContent?.trim() ?? ''),
  );
}

function visibleTitles(host: HTMLElement, titles: string[]): string[] {
  const text = host.textContent ?? '';
  return titles.filter((title) => text.includes(title));
}

async function waitForOccurrences(host: HTMLElement, titles: string[]): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (visibleTitles(host, titles).length >= Math.min(3, titles.length)) return;
  }
  throw new Error('calendar did not render the seeded items');
}

function pressedModes(host: HTMLElement): string[] {
  return ['day', 'week', 'month', 'year'].filter((m) => {
    const button = Array.from(host.querySelectorAll('button')).find((el) => el.textContent === m);
    expect(button, `mode button "${m}"`).toBeDefined();
    expect(button!.getAttribute('aria-pressed')).not.toBeNull();
    return button!.getAttribute('aria-pressed') === 'true';
  });
}

describe('CalendarView mode buttons', () => {
  it('exposes exactly one pressed mode button and updates it on switch', async () => {
    const mounted = await mountCalendar(1);
    expect(pressedModes(mounted.host)).toEqual(['month']);

    await switchMode(mounted.host, 'week');
    expect(pressedModes(mounted.host)).toEqual(['week']);

    await switchMode(mounted.host, 'year');
    expect(pressedModes(mounted.host)).toEqual(['year']);

    await switchMode(mounted.host, 'day');
    expect(pressedModes(mounted.host)).toEqual(['day']);

    await unmount(mounted);
  });
});

describe('CalendarView heading', () => {
  it('renders exactly one level-1 heading named Calendar before any h2/h3', async () => {
    const mounted = await mountCalendar(1);

    const headings = Array.from(mounted.host.querySelectorAll('h1'));
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent?.trim()).toBe('Calendar');
    expect(Array.from(headings[0].classList)).toEqual(
      expect.arrayContaining(['text-2xl', 'font-bold', 'text-fg']),
    );
    const firstHeading = mounted.host.querySelector('h1, h2, h3');
    expect(firstHeading?.tagName).toBe('H1');

    await unmount(mounted);
  });
});

describe('CalendarView target sizes', () => {
  it('gives the day add a 44x44 hit area and the Today control a 24px minimum height', async () => {
    const mounted = await mountCalendar(1);

    const add = mounted.host.querySelector<HTMLElement>('[aria-label^="Add item on "]');
    expect(add).not.toBeNull();
    expect(add!.className).toContain('h-11');
    expect(add!.className).toContain('w-11');

    const today = Array.from(mounted.host.querySelectorAll('button')).find(
      (el) => el.textContent === 'Today',
    );
    expect(today).toBeDefined();
    expect(today!.className).toContain('min-h-6');
    // `touch-target` floors it at 44px on coarse pointers (#195 CSS); desktop min-h-6 above is unchanged.
    expect(today!.className).toContain('touch-target');

    await unmount(mounted);
  });

  it('floors mode buttons at 44px on coarse pointers via aria-pressed (#195 CSS)', async () => {
    const mounted = await mountCalendar(1);
    for (const m of ['day', 'week', 'month', 'year']) {
      const button = Array.from(mounted.host.querySelectorAll('button')).find(
        (el) => el.textContent === m,
      );
      expect(button, `mode button "${m}"`).toBeDefined();
      expect(button!.getAttribute('aria-pressed')).not.toBeNull();
    }
    await unmount(mounted);
  });
});

describe('CalendarView overflow affordance', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([]);
  });

  it('caps a month day at 3 and reveals all 6 titles from +3 more', async () => {
    const titles = await seedTasksOnToday(6);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, titles);

    const control = moreControl(mounted.host);
    expect(control).toBeDefined();
    expect(control!.textContent).toBe('+3 more');
    expect(visibleTitles(mounted.host, titles)).toHaveLength(3);

    await act(async () => {
      control!.click();
    });
    expect(visibleTitles(mounted.host, titles)).toHaveLength(6);
    await unmount(mounted);
  });

  it('collapses back to the capped list on a second activation', async () => {
    const titles = await seedTasksOnToday(6);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, titles);

    await act(async () => {
      moreControl(mounted.host)!.click();
    });
    const collapse = moreControl(mounted.host);
    expect(collapse).toBeUndefined();
    expect(visibleTitles(mounted.host, titles)).toHaveLength(6);

    const showLess = Array.from(mounted.host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === 'Show less',
    );
    expect(showLess).toBeDefined();
    await act(async () => {
      showLess!.click();
    });
    expect(visibleTitles(mounted.host, titles)).toHaveLength(3);
    expect(moreControl(mounted.host)?.textContent).toBe('+3 more');
    await unmount(mounted);
  });

  it('keeps the default rendering free of a control at 3 or fewer items', async () => {
    const titles = await seedTasksOnToday(3);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, titles);

    expect(moreControl(mounted.host)).toBeUndefined();
    expect(visibleTitles(mounted.host, titles)).toHaveLength(3);
    await unmount(mounted);
  });

  it('caps a year card at 5 and reveals all 6 titles from +1 more', async () => {
    const titles = await seedTasksOnToday(6);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, titles);
    await switchMode(mounted.host, 'year');
    await waitForOccurrences(mounted.host, titles);

    const control = moreControl(mounted.host);
    expect(control).toBeDefined();
    expect(control!.textContent).toBe('+1 more');
    expect(visibleTitles(mounted.host, titles)).toHaveLength(5);

    await act(async () => {
      control!.click();
    });
    expect(visibleTitles(mounted.host, titles)).toHaveLength(6);
    await unmount(mounted);
  });

  it('keeps the default year card free of a control at 5 or fewer items', async () => {
    const titles = await seedTasksOnToday(5);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, titles);
    await switchMode(mounted.host, 'year');
    await waitForOccurrences(mounted.host, titles);

    expect(moreControl(mounted.host)).toBeUndefined();
    expect(visibleTitles(mounted.host, titles)).toHaveLength(5);
    await unmount(mounted);
  });
});

describe('CalendarView mobile kind dots (#156)', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([]);
  });

  function dotsFor(host: HTMLElement, key: string): HTMLElement {
    const cell = dayCell(host, key);
    const dots = cell.querySelector<HTMLElement>('[data-testid="day-dots"]');
    expect(dots, `dots for ${key}`).not.toBeNull();
    return dots!;
  }

  it('shows ≤3 kind dots below sm with a capped overflow, chips hidden below sm', async () => {
    // 11 items: 3 distinct kinds + 8 tasks. Occurrence order is by id, so assert
    // the kind-class set on a 3-item day and the cap on this 11-item day separately.
    await itemRepo.replaceAll(
      Array.from({ length: 11 }, (_, i) =>
        createItem({ kind: 'task', title: `Task ${i + 1}`, start: todayKey() }),
      ),
    );
    const mounted = await mountCalendar(1);
    await waitUntil(
      () =>
        mounted.host
          .querySelector('[data-testid="day-dots"]')
          ?.querySelectorAll('span.rounded-full').length === 3,
      'mobile kind dots',
    );

    const dots = dotsFor(mounted.host, todayKey());
    expect(dots.className).toContain('sm:hidden');
    expect(dots.querySelectorAll('span.rounded-full')).toHaveLength(3);
    expect(dots.textContent).toContain('+9');

    // Desktop chips render alongside, hidden below sm.
    const chips = Array.from(dayCell(mounted.host, todayKey()).children).find(
      (el) => el.className.includes('hidden') && !el.className.includes('sm:hidden'),
    ) as HTMLElement;
    expect(chips.className).toContain('hidden');
    expect(chips.className).toContain('sm:block');
    // First-3 shown are id-ordered, not title-ordered.
    expect(chips.textContent).toMatch(/Task \d/);

    // The dots cell still selects the day via the #154 day button.
    const dayButton = mounted.host.querySelector<HTMLElement>(
      `[aria-label="Select ${todayKey()}"]`,
    )!;
    await act(async () => {
      dayButton.click();
    });
    expect(dayButton.getAttribute('aria-current')).toBe('date');
    expect(mounted.host.querySelector(`[aria-label="Agenda for ${todayKey()}"]`)).not.toBeNull();
    await unmount(mounted);
  });

  it('shows no overflow text at 3 items and in week mode too', async () => {
    // Exactly 3 items of distinct kinds: all three dot classes, no overflow.
    await itemRepo.replaceAll([
      createItem({ kind: 'task', title: 'Task one', start: todayKey() }),
      createItem({ kind: 'habit', title: 'Habit two', start: todayKey() }),
      createItem({ kind: 'note', title: 'Note three', start: todayKey() }),
    ]);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, ['Task one', 'Habit two', 'Note three']);
    await switchMode(mounted.host, 'week');

    const dots = dotsFor(mounted.host, todayKey());
    expect(dots.querySelectorAll('span.rounded-full')).toHaveLength(3);
    const dotClasses = Array.from(dots.querySelectorAll('span.rounded-full')).map((el) =>
      el.className.split(' ').find((c) => c.startsWith('bg-')),
    );
    expect(dotClasses.sort()).toEqual(['bg-accent', 'bg-q3', 'bg-q4']);
    expect(dots.textContent).not.toContain('+');
    await unmount(mounted);
  });
});

function dayCell(host: HTMLElement, key: string): HTMLElement {
  const add = host.querySelector<HTMLElement>(`[aria-label="Add item on ${key}"]`);
  expect(add, `day cell "${key}"`).not.toBeNull();
  return add!.parentElement!.parentElement!;
}

describe('CalendarView moved occurrence bucketing', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([]);
  });

  it('buckets a moved occurrence on its destination day only', async () => {
    const now = new Date();
    const candidateKey = formatISODate(new Date(now.getFullYear(), now.getMonth(), 20));
    const destKey = formatISODate(new Date(now.getFullYear(), now.getMonth(), 15));
    const item = createItem({
      kind: 'task',
      title: 'Series',
      start: candidateKey,
      allDay: true,
    });
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: { [candidateKey]: { start: destKey, title: 'Moved occurrence' } },
    };
    await itemRepo.replaceAll([item]);

    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, ['Moved occurrence']);

    expect(dayCell(mounted.host, destKey).textContent).toContain('Moved occurrence');
    expect(dayCell(mounted.host, candidateKey).textContent).not.toContain('Moved occurrence');
    await unmount(mounted);
  });
});

function yearCardItems(host: HTMLElement, label: string): string[] {
  const heading = Array.from(host.querySelectorAll('h3')).find((el) => el.textContent === label);
  expect(heading, `year card "${label}"`).toBeDefined();
  const card = heading!.closest('.card')!;
  return Array.from(card.querySelectorAll('button')).map((el) => el.textContent ?? '');
}

/** Items that exercise `count`, `until`, month-end clamping and a one-off. */
function yearFixtureItems(year: number): Item[] {
  const weekly = createItem({
    kind: 'task',
    title: 'Standup',
    start: formatISODate(new Date(year, 0, 5)),
    allDay: true,
  });
  weekly.recurrence = {
    freq: 'weekly',
    interval: 1,
    weekStartsOn: 1,
    byWeekday: [1],
    count: 4,
    exceptions: [],
    overrides: {},
  };
  const clamped = createItem({
    kind: 'task',
    title: 'Invoice',
    start: formatISODate(new Date(year, 0, 31)),
    allDay: true,
  });
  clamped.recurrence = {
    freq: 'monthly',
    interval: 1,
    weekStartsOn: 1,
    until: formatISODate(new Date(year, 2, 15)),
    exceptions: [],
    overrides: {},
  };
  const oneOff = createItem({
    kind: 'task',
    title: 'Dentist',
    start: formatISODate(new Date(year, 5, 15)),
    allDay: true,
  });
  return [weekly, clamped, oneOff];
}

describe('CalendarView year expansion', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([]);
    vi.mocked(expandOccurrences).mockClear();
  });

  it('expands the year range once instead of once per month card', async () => {
    const titles = await seedTasksOnToday(1);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, titles);

    vi.mocked(expandOccurrences).mockClear();
    await switchMode(mounted.host, 'year');
    await waitForOccurrences(mounted.host, titles);

    expect(vi.mocked(expandOccurrences).mock.calls).toHaveLength(1);
    await unmount(mounted);
  });

  it('renders each month card exactly as a per-month expansion would', async () => {
    const year = new Date().getFullYear();
    const items = yearFixtureItems(year);
    await itemRepo.replaceAll(items);
    const mounted = await mountCalendar(1);
    await switchMode(mounted.host, 'year');
    await waitForOccurrences(mounted.host, ['Standup', 'Invoice', 'Dentist']);

    for (let index = 0; index < 12; index++) {
      const from = new Date(year, index, 1);
      const to = endOfMonthDate(from);
      const expected = items
        .flatMap((item) => expandOccurrences(item, from, to))
        .sort((a, b) => (a.start ?? a.occKey).localeCompare(b.start ?? b.occKey))
        .map((occ) => `${parseLocalDate(occ.occKey)!.getDate()}${occ.title}`);
      expect(yearCardItems(mounted.host, formatDisplayDate(from, 'MMMM'))).toEqual(expected);
    }

    await unmount(mounted);
  });
});

async function mountCalendarPreserving(): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <DndContext>
        <CalendarView />
      </DndContext>,
    );
  });
  return { host, root };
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

async function waitForPersisted(check: (s: AppSettings) => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check(await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS))) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('calendar view was not persisted');
}

describe('CalendarView persisted view', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([]);
  });

  it('restores Week mode and a future anchored week after remount; Today resets', async () => {
    const expectedAnchor = formatISODate(addWeeks(new Date(), 6));
    const mounted = await mountCalendar(1);
    await switchMode(mounted.host, 'week');
    const next = Array.from(mounted.host.querySelectorAll('button')).find(
      (el) => el.getAttribute('aria-label') === 'Next',
    )!;
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        next.click();
      });
    }
    await waitForPersisted((s) => s.calendarMode === 'week' && s.calendarAnchor === expectedAnchor);
    await unmount(mounted);

    const remounted = await mountCalendarPreserving();
    await waitUntil(
      () =>
        pressedModes(remounted.host).includes('week') &&
        firstDayKey(remounted.host) ===
          formatISODate(startOfWeek(parseLocalDate(expectedAnchor)!, 1)),
      'week mode and anchored week were not restored',
    );

    const todayButton = Array.from(remounted.host.querySelectorAll('button')).find(
      (el) => el.textContent === 'Today',
    )!;
    await act(async () => {
      todayButton.click();
    });
    expect(firstDayKey(remounted.host)).toBe(formatISODate(startOfWeek(new Date(), 1)));
    await unmount(remounted);
  });

  it('shows today in Day mode on remount instead of a stale anchor', async () => {
    await settingsRepo.set('app', {
      ...DEFAULT_SETTINGS,
      calendarMode: 'day',
      calendarAnchor: formatISODate(addMonths(new Date(), 2)),
    });
    const mounted = await mountCalendarPreserving();
    await waitUntil(() => pressedModes(mounted.host).includes('day'), 'day mode was not restored');
    expect(mounted.host.querySelector('h2')?.textContent).toBe(
      formatDisplayDate(new Date(), 'EEEE, MMM d, yyyy'),
    );
    await unmount(mounted);
  });
});

describe('CalendarView jump to date', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([]);
  });

  function jumpInput(host: HTMLElement): HTMLInputElement {
    const label = Array.from(host.querySelectorAll('label')).find(
      (el) => el.textContent?.trim() === 'Jump to date',
    );
    expect(label).toBeDefined();
    const input = host.querySelector<HTMLInputElement>('input[type="date"]');
    expect(input).not.toBeNull();
    expect(input!.id).toBe(label!.htmlFor);
    expect(input!.id).not.toBe('');
    return input!;
  }

  async function setJumpValue(input: HTMLInputElement, value: string): Promise<void> {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('anchors January 2027 from a labelled 2027-01-15 jump in Month mode', async () => {
    const mounted = await mountCalendar(1);
    await setJumpValue(jumpInput(mounted.host), '2027-01-15');
    expect(mounted.host.querySelector('h2')?.textContent).toBe('January 2027');
    await waitForPersisted((s) => s.calendarMode === 'month' && s.calendarAnchor === '2027-01-15');
    await unmount(mounted);
  });

  it('leaves the view unchanged for cleared or invalid input', async () => {
    const mounted = await mountCalendar(1);
    const input = jumpInput(mounted.host);
    const title = mounted.host.querySelector('h2')?.textContent;
    const firstDay = firstDayKey(mounted.host);

    await setJumpValue(input, '');
    expect(mounted.host.querySelector('h2')?.textContent).toBe(title);
    expect(firstDayKey(mounted.host)).toBe(firstDay);

    await setJumpValue(input, '2027-13-45');
    expect(mounted.host.querySelector('h2')?.textContent).toBe(title);
    expect(firstDayKey(mounted.host)).toBe(firstDay);
    await unmount(mounted);
  });
});

describe('CalendarView day empty-state action (#197)', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([]);
    useUiStore.getState().closeEditor();
  });

  it('opens a task editor prefilled with the jumped-to anchor date', async () => {
    const mounted = await mountCalendar(1);
    await switchMode(mounted.host, 'day');
    const input = mounted.host.querySelector<HTMLInputElement>('input[type="date"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, '2027-01-15');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitUntil(
      () => mounted.host.textContent?.includes('Nothing scheduled') ?? false,
      'day empty state',
    );
    expect(mounted.host.textContent).not.toContain('Drag items here');
    expect(mounted.host.textContent).toContain('Tap New task');
    const button = [...mounted.host.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === 'New task',
    )!;
    expect(button.className).toContain('bg-accent');
    await act(async () => button.click());
    const editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.kind).toBe('task');
    expect(editor.item?.start).toBe('2027-01-15');
    await unmount(mounted);
  });
});

describe('CalendarView day agenda panel (#154)', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([]);
    useUiStore.getState().closeEditor();
  });

  function dayButton(host: HTMLElement, key: string): HTMLButtonElement {
    const button = host.querySelector<HTMLButtonElement>(`[aria-label="Select ${key}"]`);
    expect(button, `Select ${key}`).not.toBeNull();
    return button!;
  }
  function panelFor(host: HTMLElement, key: string): HTMLElement {
    const panel = host.querySelector<HTMLElement>(`[aria-label="Agenda for ${key}"]`);
    expect(panel, `Agenda for ${key}`).not.toBeNull();
    return panel!;
  }
  async function click(el: HTMLElement): Promise<void> {
    await act(async () => {
      el.click();
    });
  }
  function panelButton(panel: HTMLElement, predicate: (el: HTMLButtonElement) => boolean) {
    return Array.from(panel.querySelectorAll('button')).find(predicate);
  }

  it('selecting a month day marks it and lists all 5 items uncapped in the panel', async () => {
    const titles = await seedTasksOnToday(5);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, titles);
    const key = todayKey();
    expect(mounted.host.querySelector('[aria-label^="Agenda for"]')).toBeNull();

    await click(dayButton(mounted.host, key));

    const button = dayButton(mounted.host, key);
    expect(button.getAttribute('aria-current')).toBe('date');
    expect(button.className).toContain('ring-accent');
    expect(button.className).toContain('h-11');
    expect(button.className).toContain('w-11');
    const panel = panelFor(mounted.host, key);
    expect(panelButton(panel, (el) => el.textContent?.includes('Overflow item 5'))).toBeDefined();
    expect(
      Array.from(panel.querySelectorAll('button')).filter((el) =>
        titles.some((t) => el.textContent?.includes(t)),
      ),
    ).toHaveLength(5);
    await unmount(mounted);
  });

  it('panel item opens editor with Day-mode occurrence key; panel Add is prefilled', async () => {
    const now = new Date();
    const first = formatISODate(new Date(now.getFullYear(), now.getMonth(), 1));
    const fifteenth = formatISODate(new Date(now.getFullYear(), now.getMonth(), 15));
    const item = createItem({ kind: 'task', title: 'Series task', start: first, allDay: true });
    item.recurrence = {
      freq: 'daily',
      interval: 1,
      weekStartsOn: 1,
      exceptions: [],
      overrides: {},
    };
    await itemRepo.replaceAll([item]);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, ['Series task']);

    await click(dayButton(mounted.host, fifteenth));
    const panel = panelFor(mounted.host, fifteenth);
    expect(panel.textContent).toContain('Series task');
    await click(panelButton(panel, (el) => el.textContent?.includes('Series task') ?? false)!);
    let editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.id).toBe(item.id);
    expect(editor.occurrenceKey).toBe(fifteenth);

    await click(panelButton(panel, (el) => el.textContent?.trim() === 'Add')!);
    editor = useUiStore.getState().editor;
    expect(editor.item?.kind).toBe('task');
    expect(editor.item?.start).toBe(fifteenth);
    await unmount(mounted);
  });

  it('selects a leading out-of-month day and prefills Add with it', async () => {
    const mounted = await mountCalendar(1);
    const leading = formatISODate(startOfWeek(new Date(2027, 0, 1), 1));
    expect(leading < '2027-01-01').toBe(true);
    const input = mounted.host.querySelector<HTMLInputElement>('input[type="date"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, '2027-01-15');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitUntil(
      () => mounted.host.querySelector(`[aria-label="Select ${leading}"]`) !== null,
      'leading day rendered',
    );

    await click(dayButton(mounted.host, leading));

    expect(dayButton(mounted.host, leading).getAttribute('aria-current')).toBe('date');
    const panel = panelFor(mounted.host, leading);
    expect(panel.textContent).toContain('Nothing scheduled');
    await click(panelButton(panel, (el) => el.textContent?.trim() === 'Add')!);
    expect(useUiStore.getState().editor.item?.start).toBe(leading);
    await unmount(mounted);
  });

  it('selects a day in Week mode too', async () => {
    await seedTasksOnToday(1);
    const mounted = await mountCalendar(1);
    await waitForOccurrences(mounted.host, ['Overflow item 1']);
    await switchMode(mounted.host, 'week');
    await click(dayButton(mounted.host, todayKey()));
    expect(dayButton(mounted.host, todayKey()).getAttribute('aria-current')).toBe('date');
    expect(panelFor(mounted.host, todayKey()).textContent).toContain('Overflow item 1');
    await unmount(mounted);
  });

  it('leaves Day mode unchanged: no day-select buttons or below-grid panel', async () => {
    await seedTasksOnToday(1);
    const mounted = await mountCalendar(1);
    await switchMode(mounted.host, 'day');
    await waitForOccurrences(mounted.host, ['Overflow item 1']);
    expect(mounted.host.querySelector('[aria-label^="Select "]')).toBeNull();
    expect(mounted.host.querySelector('[aria-label^="Agenda for"]')).toBeNull();
    expect(mounted.host.textContent).toContain('Agenda');
    await unmount(mounted);
  });
});

describe('CalendarView kind filter + colour (#159)', () => {
  beforeEach(async () => {
    await itemRepo.replaceAll([
      createItem({ kind: 'task', title: 'Alpha task', start: todayKey() }),
      createItem({ kind: 'event', title: 'Beta event', start: todayKey() }),
      createItem({ kind: 'task', title: 'Done task', start: todayKey(), status: 'done' }),
      createItem({
        kind: 'habit',
        title: 'Cancelled habit',
        start: todayKey(),
        status: 'cancelled',
      }),
    ]);
  });
  const findBtn = (host: HTMLElement, pred: (el: HTMLButtonElement) => boolean) =>
    Array.from(host.querySelectorAll('button')).find(pred)!;
  const kindToggle = (host: HTMLElement, label: string) =>
    findBtn(host, (el) => (el.getAttribute('aria-label') ?? '').startsWith(`${label} items`));
  const hideCompletedToggle = (host: HTMLElement) =>
    findBtn(host, (el) => el.getAttribute('aria-label') === 'Hide completed items');
  const click = async (el: HTMLElement) => {
    await act(async () => el.click());
  };
  const selectToday = async (host: HTMLElement) =>
    click(host.querySelector<HTMLElement>(`[aria-label="Select ${todayKey()}"]`)!);
  const panelText = (host: HTMLElement) =>
    host.querySelector(`[aria-label="Agenda for ${todayKey()}"]`)?.textContent ?? '';
  const titlesIn = (scope: HTMLElement) =>
    ['Alpha task', 'Beta event', 'Done task', 'Cancelled habit'].filter((t) =>
      scope.textContent?.includes(t),
    );
  const LABELS: Record<string, string> = {
    task: 'Task',
    event: 'Event',
    habit: 'Habit',
    goal: 'Goal',
    bill: 'Bill',
    shopping: 'Shopping',
    note: 'Note',
  };

  it('legend renders all kinds ON by default with counts + distinct colour dots', async () => {
    const m = await mountCalendar(1);
    await selectToday(m.host);
    await waitUntil(() => panelText(m.host).includes('Done task'), 'day panel');
    for (const kid of ITEM_KINDS) {
      expect(kindToggle(m.host, `Hide ${LABELS[kid]}`).getAttribute('aria-pressed')).toBe('true');
    }
    expect(kindToggle(m.host, 'Hide Task').textContent).toContain('2');
    expect(kindToggle(m.host, 'Hide Event').textContent).toContain('1');
    expect(hideCompletedToggle(m.host).getAttribute('aria-pressed')).toBe('false');
    const dots = ITEM_KINDS.map((k) =>
      kindToggle(m.host, `Hide ${LABELS[k]}`)
        .querySelector('span.rounded-full')
        ?.className.split(' ')
        .find((c) => c.startsWith('bg-')),
    );
    expect(new Set(dots).size).toBe(ITEM_KINDS.length);
    await click(moreControl(m.host)!);
    const cell = dayCell(m.host, todayKey());
    const chip = (t: string) => findBtn(cell, (el) => el.textContent?.includes(t));
    expect(chip('Alpha task').className).toContain('border-accent');
    expect(chip('Beta event').className).toContain('border-q2');
    await unmount(m);
  });

  it('toggling a kind off removes it from month cells, dots, day panel, Day and Year; counts update', async () => {
    const m = await mountCalendar(1);
    await selectToday(m.host);
    await waitUntil(() => panelText(m.host).includes('Done task'), 'day panel');
    // #180: store kinds [] = all kinds; hiding Task = allow-list every other kind.
    for (const lbl of ['Event', 'Habit', 'Goal', 'Bill', 'Shopping', 'Note']) {
      await click(
        findBtn(m.host, (el) => (el.getAttribute('aria-label') ?? '').endsWith(`${lbl} items`)),
      );
    }
    expect(kindToggle(m.host, 'Show Task').getAttribute('aria-pressed')).toBe('false');
    expect(m.host.textContent).not.toContain('Alpha task');
    expect(m.host.textContent).not.toContain('Done task');
    expect(m.host.textContent).toContain('Beta event');
    // #180 count decision: counts ignore kind/preset filters (hide-completed only).
    expect(kindToggle(m.host, 'Show Task').textContent).toContain('2');
    const dayDots = m.host.querySelector('[data-testid="day-dots"]');
    expect(dayDots?.querySelectorAll('span.rounded-full')).toHaveLength(2);
    expect(dayDots?.querySelectorAll('span.bg-accent')).toHaveLength(0);
    expect(panelText(m.host)).not.toContain('Alpha task');
    expect(panelText(m.host)).toContain('Beta event');
    await switchMode(m.host, 'day');
    expect(m.host.textContent).toContain('Beta event');
    expect(m.host.textContent).not.toContain('Alpha task');
    await switchMode(m.host, 'year');
    await waitUntil(() => m.host.textContent?.includes('Beta event') ?? false, 'year view');
    expect(m.host.textContent).not.toContain('Alpha task');
    await click(kindToggle(m.host, 'Show Task'));
    expect(kindToggle(m.host, 'Hide Task').getAttribute('aria-pressed')).toBe('true');
    expect(m.host.textContent).toContain('Alpha task');
    await unmount(m);
  });

  it('hide-completed removes done+cancelled from cells and panel', async () => {
    const m = await mountCalendar(1);
    await selectToday(m.host);
    await waitUntil(() => panelText(m.host).includes('Done task'), 'day panel');
    await click(hideCompletedToggle(m.host));
    expect(hideCompletedToggle(m.host).getAttribute('aria-pressed')).toBe('true');
    expect(titlesIn(dayCell(m.host, todayKey()))).toEqual(['Alpha task', 'Beta event']);
    expect(panelText(m.host)).not.toContain('Done task');
    expect(panelText(m.host)).not.toContain('Cancelled habit');
    await unmount(m);
  });
});

describe('CalendarView shared smart filters (#180 Part B)', () => {
  const btn = (host: HTMLElement, label: string): HTMLButtonElement =>
    Array.from(host.querySelectorAll('button')).find(
      (el) => el.getAttribute('aria-label') === `Filter calendar by date ${label}`,
    )!;
  const click = async (el: HTMLElement) => {
    await act(async () => el.click());
  };
  const selectToday = async (host: HTMLElement) =>
    click(host.querySelector<HTMLElement>(`[aria-label="Select ${todayKey()}"]`)!);
  const panelText = (host: HTMLElement) =>
    host.querySelector(`[aria-label="Agenda for ${todayKey()}"]`)?.textContent ?? '';
  const panelHas = (host: HTMLElement, t: string, expectPresent: boolean) =>
    expect(panelText(host).includes(t)).toBe(expectPresent);

  beforeEach(async () => {
    await itemRepo.replaceAll([
      createItem({ kind: 'task', title: 'Today task', start: todayKey() }),
      createItem({
        kind: 'task',
        title: 'Yesterday task',
        start: formatISODate(addDays(new Date(), -1)),
      }),
      createItem({
        kind: 'task',
        title: 'Week task',
        start: formatISODate(addDays(new Date(), 6)),
      }),
      createItem({
        kind: 'task',
        title: 'Far task',
        start: formatISODate(addDays(new Date(), 10)),
      }),
      createItem({ kind: 'task', title: 'Doing task', start: todayKey(), status: 'doing' }),
      createItem({ kind: 'task', title: 'Urgent task', start: todayKey(), urgency: 'high' }),
    ]);
    useUiStore.getState().resetFilters();
  });

  async function seededMounted() {
    const m = await mountCalendar(1);
    await waitForOccurrences(m.host, ['Today task']);
    await selectToday(m.host);
    await waitUntil(() => panelText(m.host).includes('Today task'), 'day panel');
    return m;
  }

  it('store kinds hide tasks in month cells, dots and panel; toggling back shows', async () => {
    const m = await seededMounted();
    expect(panelText(m.host)).toContain('Today task');
    await act(async () => useUiStore.getState().setFilters({ kinds: ['event'] }));
    await waitUntil(() => !panelText(m.host).includes('Today task'), 'tasks hidden');
    expect(panelText(m.host)).not.toContain('Today task');
    expect(m.host.textContent).not.toContain('Today task');
    expect(m.host.querySelector('[data-testid="day-dots"]')).toBeNull();
    await act(async () => useUiStore.getState().setFilters({ kinds: [] }));
    await waitUntil(() => panelText(m.host).includes('Today task'), 'tasks back');
    expect(m.host.textContent).toContain('Today task');
    await unmount(m);
  });

  it('statuses/priorities set in the store apply in Calendar (Lists parity)', async () => {
    const m = await seededMounted();
    await act(async () => useUiStore.getState().setFilters({ statuses: ['doing'] }));
    await waitUntil(() => panelText(m.host).includes('Doing task'), 'status filter');
    panelHas(m.host, 'Today task', false);
    panelHas(m.host, 'Doing task', true);
    await act(async () => useUiStore.getState().setFilters({ statuses: [], priorities: ['high'] }));
    await waitUntil(() => panelText(m.host).includes('Urgent task'), 'priority filter');
    panelHas(m.host, 'Urgent task', true);
    panelHas(m.host, 'Today task', false);
    await unmount(m);
  });

  it.each([
    ['overdue', 'Yesterday task', ['Today task', 'Week task']],
    ['today', 'Today task', ['Yesterday task', 'Week task']],
    ['week', 'Week task', ['Yesterday task']],
    ['nodate', '__none__', ['Today task', 'Yesterday task']],
  ] as const)(
    'datePreset %s via header control filters occurrences (boundary today)',
    async (preset, present, _absent) => {
      const m = await seededMounted();
      const labels: Record<string, string> = {
        overdue: 'Overdue',
        today: 'Today',
        week: 'This week',
        nodate: 'No date',
      };
      await click(btn(m.host, labels[preset]));
      expect(useUiStore.getState().filters.datePreset).toBe(preset);
      // Panel shows only today's occs: overdue/nodate hide them all; today/week keep them.
      if (preset === 'today' || preset === 'week') panelHas(m.host, 'Today task', true);
      else panelHas(m.host, 'Today task', false);
      // Month cells show own-day items (yesterday/week/far bucket elsewhere).
      expect(m.host.textContent.includes('Yesterday task')).toBe(present === 'Yesterday task');
      expect(m.host.textContent.includes('Week task')).toBe(preset === 'week');
      expect(m.host.textContent.includes('Far task')).toBe(false);
      await unmount(m);
    },
  );

  it('clear-all from Lists chips (resetFilters) restores Calendar', async () => {
    const m = await seededMounted();
    await act(async () =>
      useUiStore
        .getState()
        .setFilters({ kinds: ['event'], datePreset: 'overdue', statuses: ['doing'] }),
    );
    await waitUntil(() => !panelText(m.host).includes('Today task'), 'filtered out');
    await act(async () => useUiStore.getState().resetFilters());
    await waitUntil(() => panelText(m.host).includes('Today task'), 'restored');
    expect(useUiStore.getState().filters.datePreset).toBeNull();
    await unmount(m);
  });

  it('kind toggle counts ignore preset filters (hide-completed only)', async () => {
    const m = await seededMounted();
    await act(async () => useUiStore.getState().setFilters({ datePreset: 'overdue' }));
    const taskToggle = Array.from(m.host.querySelectorAll('button')).find((el) =>
      (el.getAttribute('aria-label') ?? '').includes('Task items'),
    )!;
    expect(taskToggle.textContent).toContain('6');
    await unmount(m);
  });
});

describe('CalendarView draggable chips (#114 Part A)', () => {
  const title = 'Draggable event';
  beforeEach(async () => {
    await itemRepo.replaceAll([
      createItem({
        kind: 'event',
        title,
        start: `${todayKey()}T09:00`,
        end: `${todayKey()}T10:00`,
        allDay: false,
      }),
    ]);
    useUiStore.getState().resetFilters();
    useUiStore.getState().closeEditor();
  });
  function chipFor(host: HTMLElement, t: string): HTMLButtonElement {
    const chip = Array.from(host.querySelectorAll('button')).find((el) =>
      el.textContent?.includes(t),
    );
    expect(chip, `chip "${t}"`).toBeDefined();
    return chip!;
  }
  it('chip is a focusable dnd activator; click opens editor, Space does not', async () => {
    const m = await mountCalendar(1);
    await waitForOccurrences(m.host, [title]);
    const chip = chipFor(m.host, title);
    expect(chip.getAttribute('tabindex')).toBe('0');
    expect(chip.getAttribute('role')).toBe('button');
    chip.focus();
    expect(document.activeElement).toBe(chip);
    await act(async () =>
      chip.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
      ),
    );
    expect(useUiStore.getState().editor.open).toBe(false);
    await act(async () => chip.click());
    const editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.title).toBe(title);
    await unmount(m);
  });
  it('filtered-out kinds render no chip', async () => {
    const m = await mountCalendar(1);
    await waitForOccurrences(m.host, [title]);
    await act(async () => useUiStore.getState().setFilters({ kinds: ['task'] }));
    await waitUntil(() => !m.host.textContent?.includes(title), 'event filtered out');
    expect(() => chipFor(m.host, title)).toThrow();
    await unmount(m);
  });
});

describe('CalendarView day agenda rows (#114 Part B)', () => {
  const title = 'Agenda drag row';
  beforeEach(async () => {
    await itemRepo.replaceAll([
      createItem({
        kind: 'event',
        title,
        start: `${todayKey()}T09:00`,
        end: `${todayKey()}T10:00`,
        allDay: false,
      }),
    ]);
    useUiStore.getState().resetFilters();
    useUiStore.getState().closeEditor();
  });
  it('day-mode agenda row is a keyboard-focusable dnd activator; click opens editor', async () => {
    const m = await mountCalendar(1);
    await switchMode(m.host, 'day');
    await waitForOccurrences(m.host, [title]);
    // The agenda row's edit button carries dnd-kit activator attrs (ItemCard pattern).
    const row = Array.from(m.host.querySelectorAll('button')).find(
      (el) => el.textContent?.includes(title) && el.getAttribute('aria-label') === null,
    );
    expect(row, 'agenda row button').toBeDefined();
    expect(row!.getAttribute('tabindex')).toBe('0');
    expect(row!.getAttribute('role')).toBe('button');
    // The non-empty agenda is wrapped in the day droppable (#114 crit. 3).
    expect(row!.closest('div.space-y-2')?.parentElement?.className).toBe('rounded-lg');
    await act(async () => row!.click());
    const editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.title).toBe(title);
    await unmount(m);
  });
});
