// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { axe } from 'vitest-axe';
import * as axeMatchers from 'vitest-axe/matchers';

expect.extend(axeMatchers);
import { TodayView } from './TodayView';
import { WeeklyReview, type WeeklyReviewProps } from './WeeklyReview';
import { overdueOccurrences, type WeeklyReviewStats } from '@/domain/stats';
import { db } from '@/db/schema';
import { createItem } from '@/domain/itemFactory';
import { expandOccurrences } from '@/domain/recurrence';
import { addDays, formatISODate, parseLocalDate, todayKey } from '@/lib/date';
import { useUiStore } from '@/store/useUiStore';
import { settingsRepo } from '@/db/repository';
import { DEMO_SEED_KEY } from '@/lib/sampleData';
import { DEFAULT_SETTINGS, type AppSettings } from '@/types';
import type { Frequency, Item, ItemStatus } from '@/types';

let habitSeq = 0;

function habit(title: string, status: ItemStatus = 'todo'): Item {
  const key = todayKey();
  return {
    ...createItem({ kind: 'habit', title: `${title} ${++habitSeq}`, start: key }),
    occurrences: status === 'done' ? { [key]: { status: 'done', completedAt: Date.now() } } : {},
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

async function waitForHabitToggle(host: HTMLElement, label: string): Promise<HTMLButtonElement> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (button) return button;
  }
  throw new Error(`habit toggle never became ${label}`);
}

async function mount(
  element: React.ReactElement,
): Promise<{ host: HTMLElement; unmount: () => Promise<void> }> {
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

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function agendaHeading(host: HTMLElement): HTMLElement | undefined {
  return Array.from(host.querySelectorAll('h2')).find((heading) =>
    heading.textContent?.startsWith("Today's agenda"),
  );
}

beforeEach(async () => {
  await db.items.clear();
  await db.lists.clear();
  await db.settings.clear();
  useUiStore.getState().closeEditor();
});

afterAll(async () => {
  await db.delete();
});

describe('TodayView habit rendering', () => {
  it('has no axe violations', async () => {
    const journal = habit('Journal');
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Write report', start: todayKey() }),
      journal,
    ]);
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, '0/1 done');
    expect(await axe(mounted.host)).toHaveNoViolations();
    await mounted.unmount();
  });

  it('renders a daily habit only in the Habits panel and counts only agenda items', async () => {
    const journal = habit('Journal');
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Write report', start: todayKey() }),
      journal,
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, '0/1 done');

    const text = mounted.host.textContent ?? '';
    expect(countOccurrences(text, journal.title)).toBe(1);
    expect(text).toContain('0/1 done');
    expect(agendaHeading(mounted.host)?.textContent).toBe("Today's agenda1");

    await mounted.unmount();
  });

  it('excludes a completed habit from the agenda label and ring count', async () => {
    const journal = habit('Journal', 'done');
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Done task', start: todayKey(), status: 'done' }),
      createItem({ kind: 'task', title: 'Open task', start: todayKey() }),
      journal,
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, '1/2 done');

    const text = mounted.host.textContent ?? '';
    expect(countOccurrences(text, journal.title)).toBe(1);
    expect(text).toContain('1/2 done');
    expect(text).toContain('✓');
    expect(agendaHeading(mounted.host)?.textContent).toBe("Today's agenda2");

    await mounted.unmount();
  });
});

describe('TodayView habit completion', () => {
  it('toggles the habit ring and updates the streak in place', async () => {
    const journal = habit('Journal');
    await db.items.bulkPut([journal]);
    const mounted = await mount(<TodayView />);

    const before = await waitForHabitToggle(mounted.host, `Complete ${journal.title} for today`);
    expect(before.getAttribute('aria-pressed')).toBe('false');
    expect(before.classList.contains('h-11')).toBe(true);
    expect(before.classList.contains('w-11')).toBe(true);
    expect(mounted.host.textContent).toContain('0 day streak');

    await act(async () => {
      before.click();
    });

    const after = await waitForHabitToggle(mounted.host, `Undo ${journal.title} for today`);
    expect(after.getAttribute('aria-pressed')).toBe('true');
    expect(mounted.host.textContent).toContain('✓');
    expect(mounted.host.textContent).toContain('1 day streak');

    const stored = (await db.items.toArray())[0];
    expect(stored.occurrences?.[todayKey()]?.status).toBe('done');

    await mounted.unmount();
  });

  it('reverts the ring when a completed habit is toggled off', async () => {
    const journal = habit('Journal', 'done');
    await db.items.bulkPut([journal]);
    const mounted = await mount(<TodayView />);

    const before = await waitForHabitToggle(mounted.host, `Undo ${journal.title} for today`);
    expect(before.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      before.click();
    });

    const after = await waitForHabitToggle(mounted.host, `Complete ${journal.title} for today`);
    expect(after.getAttribute('aria-pressed')).toBe('false');
    expect(mounted.host.textContent).not.toContain('✓');

    await mounted.unmount();
  });
});

describe('TodayView midnight rollover (#131)', () => {
  it('flips header, agenda and habits at local midnight without remount', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-21T23:59:00'));
      const journal = habit('Journal', 'done');
      await db.items.bulkPut([
        createItem({ kind: 'task', title: 'Tuesday task', start: '2026-07-21' }),
        createItem({ kind: 'task', title: 'Wednesday task', start: '2026-07-22' }),
        journal,
      ]);
      const mounted = await mount(<TodayView />);
      try {
        await waitForText(mounted.host, 'Tuesday, July 21, 2026');
        expect(mounted.host.textContent).toContain('Tuesday task');
        expect(mounted.host.textContent).toContain('1 day streak');
        vi.setSystemTime(new Date('2026-07-22T00:01:00'));
        await act(async () => document.dispatchEvent(new Event('visibilitychange')));
        await waitForText(mounted.host, 'Wednesday, July 22, 2026');
        expect(mounted.host.textContent).toContain('Wednesday task');
        expect(mounted.host.textContent).toContain('Overdue');
        const toggle = mounted.host.querySelector<HTMLButtonElement>(
          `button[aria-label="Complete ${journal.title} for today"]`,
        );
        expect(toggle).not.toBeNull();
        expect(toggle!.disabled).toBe(false);
      } finally {
        await mounted.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TodayView habit off-schedule toggle and streak labels', () => {
  function habitWithFreq(title: string, freq: Frequency | null): Item {
    const base = createItem({ kind: 'habit', title: `${title} ${++habitSeq}`, start: todayKey() });
    return {
      ...base,
      recurrence: freq === null ? null : { ...base.recurrence!, freq },
    };
  }

  it('labels the streak by cadence for daily, non-recurring, weekly, monthly and yearly habits', async () => {
    await db.items.bulkPut([
      habitWithFreq('CadenceDaily', 'daily'),
      habitWithFreq('CadencePlain', null),
      habitWithFreq('CadenceWeekly', 'weekly'),
      habitWithFreq('CadenceMonthly', 'monthly'),
      habitWithFreq('CadenceYearly', 'yearly'),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'CadenceYearly');

    const text = mounted.host.textContent ?? '';
    expect(text).toContain('0 day streak');
    expect(text).toContain('0 week streak');
    expect(text).toContain('0 month streak');
    expect(text).toContain('0 year streak');

    await mounted.unmount();
  });

  it('disables the toggle with an explanatory label on a non-scheduled day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // Tuesday 2026-07-21 for a habit scheduled only on Mondays (from Mon 2026-07-20).
      vi.setSystemTime(new Date('2026-07-21T12:00:00'));
      const base = createItem({
        kind: 'habit',
        title: `MondayOnly ${++habitSeq}`,
        start: '2026-07-20',
      });
      await db.items.bulkPut([
        { ...base, recurrence: { ...base.recurrence!, freq: 'weekly', byWeekday: [1] } },
      ]);
      const mounted = await mount(<TodayView />);

      try {
        await waitForText(mounted.host, 'Not scheduled today (1)');
        expect(mounted.host.textContent).not.toContain(base.title);
        const group = Array.from(mounted.host.querySelectorAll('button')).find((el) =>
          el.textContent?.includes('Not scheduled today (1)'),
        );
        expect(group?.getAttribute('aria-expanded')).toBe('false');
        await act(async () => {
          group!.click();
        });
        await waitForText(mounted.host, base.title);
        const button = mounted.host.querySelector<HTMLButtonElement>(
          'button[aria-label^="Not scheduled today"]',
        );
        expect(button).not.toBeNull();
        expect(button!.disabled).toBe(true);
        expect(mounted.host.textContent).toContain('Not scheduled today');
        expect(mounted.host.textContent).toContain('0 week streak');

        await act(async () => {
          button!.click();
        });

        const stored = (await db.items.toArray())[0];
        expect(stored.occurrences).toEqual({});
      } finally {
        await mounted.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TodayView progress semantics', () => {
  it('exposes the agenda ring as a named progressbar', async () => {
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Done task', start: todayKey(), status: 'done' }),
      createItem({ kind: 'task', title: 'Open task', start: todayKey() }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, '1/2 done');

    const bar = mounted.host.querySelector('[role="progressbar"]');
    expect(bar).not.toBeNull();
    expect(bar!.getAttribute('aria-valuenow')).toBe('50');
    expect(bar!.getAttribute('aria-label')).toBe("Today's agenda progress: 50% complete");

    await mounted.unmount();
  });

  it('hides the habit ring because its toggle button is already labelled', async () => {
    const journal = habit('Journal');
    await db.items.bulkPut([journal]);
    const mounted = await mount(<TodayView />);

    const toggle = await waitForHabitToggle(mounted.host, `Complete ${journal.title} for today`);
    expect(toggle.querySelector('[role="progressbar"]')).toBeNull();
    expect(toggle.querySelector('[aria-hidden="true"]')).not.toBeNull();

    await mounted.unmount();
  });
});

function sectionByTitle(host: HTMLElement, prefix: string): HTMLElement | undefined {
  return Array.from(host.querySelectorAll('section')).find((section) =>
    section.querySelector('h2')?.textContent?.startsWith(prefix),
  );
}

function moreButton(section: HTMLElement | undefined): HTMLButtonElement | undefined {
  if (!section) return undefined;
  return Array.from(section.querySelectorAll('button')).find((el) =>
    /^\+\d+ more$/.test(el.textContent?.trim() ?? ''),
  );
}

function showLessButton(section: HTMLElement | undefined): HTMLButtonElement | undefined {
  if (!section) return undefined;
  return Array.from(section.querySelectorAll('button')).find(
    (el) => el.textContent?.trim() === 'Show less',
  );
}

function countText(section: HTMLElement | undefined, needle: string): number {
  return (section?.textContent ?? '').split(needle).length - 1;
}

describe('TodayView overdue without a silent cutoff (#71)', () => {
  const day = (offset: number) => formatISODate(addDays(new Date(), offset));

  it('lists 46-day and 90-day overdue items with a true badge and +N more count', async () => {
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Ancient46', start: day(-46) }),
      createItem({ kind: 'task', title: 'Ancient90', start: day(-90) }),
      createItem({ kind: 'task', title: 'Ancient2y', start: day(-730) }),
      ...Array.from({ length: 5 }, (_, i) =>
        createItem({ kind: 'task', title: `Recent overdue ${i}`, start: day(-1) }),
      ),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Overdue8');
    const section = sectionByTitle(mounted.host, 'Overdue')!;
    expect(section.querySelector('h2')?.textContent).toBe('Overdue8');
    expect(countText(section, 'Recent overdue ')).toBe(5);
    expect(countText(section, 'Ancient')).toBe(1);
    expect(moreButton(section)?.textContent).toBe('+2 more');

    await act(async () => {
      moreButton(section)!.click();
    });
    const expanded = sectionByTitle(mounted.host, 'Overdue')!;
    expect(expanded.textContent).toContain('Ancient46');
    expect(expanded.textContent).toContain('Ancient90');
    expect(expanded.textContent).toContain('Ancient2y');
    expect(expanded.textContent).toContain('730d ago');
    expect(showLessButton(expanded)).toBeDefined();
    expect(moreButton(expanded)).toBeUndefined();
    await mounted.unmount();
  });

  it('feeds the Weekly Review carry-over from the same unbounded overdue set', async () => {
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
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Review ancient', start: day(-90), listId: 'list-1' }),
      createItem({ kind: 'task', title: 'Review recent', start: day(-2), listId: 'list-1' }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Overdue2');
    const review = Array.from(mounted.host.querySelectorAll('section')).find((s) =>
      s.querySelector('h2')?.textContent?.startsWith('Weekly review'),
    )!;
    expect(review.textContent).toContain('Task · Work · 2');
    await mounted.unmount();
  });

  it('runs triage actions on an ancient row and removes it with a true count drop', async () => {
    const ancient = createItem({ kind: 'task', title: 'Triage ancient', start: day(-90) });
    await db.items.bulkPut([
      ancient,
      createItem({ kind: 'task', title: 'Triage keep', start: day(-1) }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Overdue2');
    const done = mounted.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Mark Triage ancient as done"]',
    )!;
    expect(done).not.toBeNull();
    await act(async () => {
      done.click();
    });

    for (let attempt = 0; attempt < 200; attempt++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      if (sectionByTitle(mounted.host, 'Overdue')?.querySelector('h2')?.textContent === 'Overdue1')
        break;
    }
    expect(sectionByTitle(mounted.host, 'Overdue')?.querySelector('h2')?.textContent).toBe(
      'Overdue1',
    );
    expect((await db.items.get(ancient.id))?.occurrences[day(-90)]?.status).toBe('done');
    await mounted.unmount();
  });

  it('tallies an ancient daily series instantly without materializing its age', () => {
    const ancientBase = createItem({ kind: 'task', title: 'Ancient daily', start: '2005-01-01' });
    const ancient: Item = {
      ...ancientBase,
      recurrence: {
        freq: 'daily',
        interval: 1,
        weekStartsOn: 1,
        exceptions: [],
        overrides: {},
      },
    };
    const started = performance.now();
    const result = overdueOccurrences([ancient], todayKey(), 6);
    const elapsed = performance.now() - started;
    expect(result.occurrences.length).toBe(6);
    expect(result.total).toBeGreaterThan(7000);
    expect(result.capped).toBe(true);
    expect(elapsed).toBeLessThan(500);
  });
});

describe("TodayView what's next", () => {
  it('promotes the timed task over an all-day note', async () => {
    await db.items.bulkPut([
      createItem({ kind: 'note', title: 'An all-day note', start: todayKey() }),
      createItem({
        kind: 'task',
        title: 'Timed task',
        start: `${todayKey()}T09:00`,
        allDay: false,
      }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, "What's next");
    const banner = Array.from(mounted.host.querySelectorAll('div')).find((el) =>
      el.textContent?.startsWith("What's next"),
    );
    expect(banner?.textContent).toContain('Timed task');
    expect(banner?.textContent).not.toContain('An all-day note');

    await mounted.unmount();
  });
});

describe('TodayView truncated sections', () => {
  it('shows +N more for overdue, keeps the badge equal to the reachable count, and reveals rows', async () => {
    const yesterday = formatISODate(addDays(new Date(), -1));
    await db.items.bulkPut(
      Array.from({ length: 7 }, (_, i) =>
        createItem({ kind: 'task', title: `Overdue ${i}`, start: yesterday }),
      ),
    );
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Overdue7');
    const section = sectionByTitle(mounted.host, 'Overdue');
    expect(section?.querySelector('h2')?.textContent).toBe('Overdue7');
    expect(countText(section, 'Overdue ')).toBe(6);
    expect(moreButton(section)?.textContent).toBe('+1 more');

    await act(async () => {
      moreButton(section)!.click();
    });
    expect(countText(sectionByTitle(mounted.host, 'Overdue'), 'Overdue ')).toBe(7);
    expect(moreButton(sectionByTitle(mounted.host, 'Overdue'))).toBeUndefined();
    expect(showLessButton(sectionByTitle(mounted.host, 'Overdue'))).toBeDefined();

    await mounted.unmount();
  });

  it('caps bills due soon at 6 and reveals the rest', async () => {
    const today = todayKey();
    await db.items.bulkPut(
      Array.from({ length: 7 }, (_, i) =>
        createItem({ kind: 'bill', title: `Bill ${i}`, start: today }),
      ),
    );
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Bills due soon7');
    const section = sectionByTitle(mounted.host, 'Bills due soon');
    expect(section?.querySelector('h2')?.textContent).toBe('Bills due soon7');
    expect(countText(section, 'Bill ')).toBe(6);

    await act(async () => {
      moreButton(section)!.click();
    });
    expect(countText(sectionByTitle(mounted.host, 'Bills due soon'), 'Bill ')).toBe(7);

    await mounted.unmount();
  });

  it('caps goal progress at 4 and reveals the rest', async () => {
    await db.items.bulkPut(
      Array.from({ length: 5 }, (_, i) => createItem({ kind: 'goal', title: `Target ${i}` })),
    );
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Goal progress5');
    const section = sectionByTitle(mounted.host, 'Goal progress');
    expect(section?.querySelector('h2')?.textContent).toBe('Goal progress5');
    expect(countText(section, 'Target ')).toBe(4);

    await act(async () => {
      moreButton(section)!.click();
    });
    expect(countText(sectionByTitle(mounted.host, 'Goal progress'), 'Target ')).toBe(5);

    await mounted.unmount();
  });

  it('excludes a cancelled bill from bills due soon but keeps an unpaid bill', async () => {
    const today = todayKey();
    await db.items.bulkPut([
      {
        ...createItem({ kind: 'bill', title: 'Cancelled bill', start: today }),
        occurrences: { [today]: { status: 'cancelled', completedAt: null } },
      },
      createItem({ kind: 'bill', title: 'Unpaid bill', start: today }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Unpaid bill');
    const section = sectionByTitle(mounted.host, 'Bills due soon');
    expect(section?.querySelector('h2')?.textContent).toBe('Bills due soon1');
    expect(section?.textContent).toContain('Unpaid bill');
    expect(section?.textContent).not.toContain('Cancelled bill');

    await mounted.unmount();
  });

  it('excludes cancelled from agenda count, progress and rows', async () => {
    const today = todayKey();
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Done task', start: today, status: 'done' }),
      createItem({ kind: 'task', title: 'Open task', start: today }),
      {
        ...createItem({ kind: 'task', title: 'Cancelled task', start: today }),
        occurrences: { [today]: { status: 'cancelled', completedAt: null } },
      },
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Open task');
    const text = mounted.host.textContent ?? '';
    expect(text).toContain('1/2 done');
    expect(agendaHeading(mounted.host)?.textContent).toBe("Today's agenda2");
    expect(countOccurrences(text, 'Cancelled task')).toBe(0);
    const bar = mounted.host.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('50');
    expect(bar?.getAttribute('aria-label')).toBe("Today's agenda progress: 50% complete");

    await mounted.unmount();
  });

  it('renders no more-control when a section is within its cap', async () => {
    await db.items.bulkPut([
      createItem({
        kind: 'task',
        title: 'Overdue A',
        start: formatISODate(addDays(new Date(), -1)),
      }),
      createItem({ kind: 'goal', title: 'Target A' }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Overdue A');
    expect(moreButton(sectionByTitle(mounted.host, 'Overdue'))).toBeUndefined();
    expect(moreButton(sectionByTitle(mounted.host, 'Goal progress'))).toBeUndefined();

    await mounted.unmount();
  });
});

describe('TodayView tomorrow preview', () => {
  const tomorrow = () => formatISODate(addDays(new Date(), 1));

  function addButton(section: HTMLElement | undefined): HTMLButtonElement | undefined {
    return Array.from(section?.querySelectorAll('button') ?? []).find(
      (el) => el.textContent?.trim() === 'Add',
    );
  }

  it('lists tomorrow occurrences with times, excluding cancelled and habits', async () => {
    const key = tomorrow();
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Tomorrow task', start: `${key}T09:00`, allDay: false }),
      {
        ...createItem({ kind: 'task', title: 'Cancelled tomorrow', start: key }),
        occurrences: { [key]: { status: 'cancelled', completedAt: null } },
      },
      createItem({ kind: 'habit', title: 'Tomorrow habit', start: key }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Tomorrow task');
    const section = sectionByTitle(mounted.host, 'Tomorrow');
    expect(section?.querySelector('h2')?.textContent).toBe('Tomorrow1');
    expect(section?.textContent).toContain('09:00');
    expect(section?.textContent).not.toContain('Cancelled tomorrow');
    expect(section?.textContent).not.toContain('Tomorrow habit');

    await act(async () => {
      addButton(section)!.click();
    });
    const editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.kind).toBe('task');
    expect(editor.item?.start).toBe(key);

    await mounted.unmount();
  });

  it('shows Nothing tomorrow with the same prefilled Add when empty', async () => {
    await db.items.bulkPut([createItem({ kind: 'task', title: 'Today only', start: todayKey() })]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Nothing tomorrow');
    const section = sectionByTitle(mounted.host, 'Tomorrow');
    expect(section?.querySelector('h2')?.textContent).toBe('Tomorrow0');
    expect(section?.textContent).not.toContain('Today only');

    await act(async () => {
      addButton(section)!.click();
    });
    expect(useUiStore.getState().editor.item?.start).toBe(tomorrow());

    await mounted.unmount();
  });
});

describe('TodayView completed collapse', () => {
  function completedToggle(scope: HTMLElement): HTMLButtonElement | undefined {
    return Array.from(scope.querySelectorAll('button')).find((el) =>
      el.textContent?.includes('Completed ('),
    );
  }

  it('collapses completed at the agenda bottom and restores working checkboxes on expand', async () => {
    const today = todayKey();
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Done thing', start: today, status: 'done' }),
      createItem({ kind: 'task', title: 'Open thing', start: today }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Completed (1)');
    const agenda = sectionByTitle(mounted.host, "Today's agenda")!;
    expect(mounted.host.textContent).toContain('1/2 done');
    expect(agenda.textContent).toContain('Open thing');
    expect(agenda.textContent).not.toContain('Done thing');
    expect((agenda.textContent ?? '').indexOf('Open thing')).toBeLessThan(
      (agenda.textContent ?? '').indexOf('Completed (1)'),
    );
    expect(sectionByTitle(mounted.host, 'Tomorrow')?.textContent).not.toContain('Done thing');
    const toggle = completedToggle(agenda)!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      toggle.click();
    });
    const completed = sectionByTitle(mounted.host, 'Completed')!;
    expect(completedToggle(completed)?.getAttribute('aria-expanded')).toBe('true');
    expect(completed.textContent).toContain('Done thing');
    const checkbox = completed.querySelector<HTMLButtonElement>(
      'button[aria-label="Mark as not done"]',
    );
    expect(checkbox).not.toBeNull();

    await act(async () => {
      checkbox!.click();
    });
    await waitForText(mounted.host, '0/2 done');
    expect(sectionByTitle(mounted.host, 'Completed')).toBeUndefined();
    expect(sectionByTitle(mounted.host, "Today's agenda")?.textContent).toContain('Done thing');

    await mounted.unmount();
  });

  it('shows no empty state when the agenda has only completed items', async () => {
    await db.items.bulkPut([
      createItem({ kind: 'task', title: 'Only done', start: todayKey(), status: 'done' }),
    ]);
    const mounted = await mount(<TodayView />);

    await waitForText(mounted.host, 'Completed (1)');
    const agenda = sectionByTitle(mounted.host, "Today's agenda")!;
    expect(agendaHeading(mounted.host)?.textContent).toBe("Today's agenda1");
    expect(mounted.host.textContent).toContain('1/1 done');
    expect(agenda.textContent).not.toContain('Nothing scheduled today');
    expect(agenda.textContent).not.toContain('Only done');
    expect(completedToggle(agenda)?.getAttribute('aria-expanded')).toBe('false');

    await mounted.unmount();
  });
});

describe('TodayView due-today habit grouping', () => {
  it('shows due-today progress, expands due habits and collapses not-today habits', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // Tuesday 2026-07-21; weekly habit is Monday-only.
      vi.setSystemTime(new Date('2026-07-21T12:00:00'));
      const dueDone = {
        ...createItem({ kind: 'habit', title: `DueDone ${++habitSeq}`, start: '2026-07-21' }),
        occurrences: { '2026-07-21': { status: 'done' as ItemStatus, completedAt: Date.now() } },
      };
      const dueOpen = createItem({
        kind: 'habit',
        title: `DueOpen ${++habitSeq}`,
        start: '2026-07-21',
      });
      const monday = createItem({
        kind: 'habit',
        title: `MondayOnly ${++habitSeq}`,
        start: '2026-07-20',
      });
      await db.items.bulkPut([
        dueDone,
        dueOpen,
        { ...monday, recurrence: { ...monday.recurrence!, freq: 'weekly', byWeekday: [1] } },
      ]);
      const mounted = await mount(<TodayView />);
      try {
        await waitForText(mounted.host, '1/2 done today');
        const section = sectionByTitle(mounted.host, 'Habits')!;
        expect(section.textContent).toContain(dueDone.title);
        expect(section.textContent).toContain(dueOpen.title);
        expect(section.textContent).not.toContain(monday.title);
        const group = Array.from(section.querySelectorAll('button')).find((el) =>
          el.textContent?.includes('Not scheduled today (1)'),
        );
        expect(group?.getAttribute('aria-expanded')).toBe('false');

        await act(async () => {
          group!.click();
        });
        expect(sectionByTitle(mounted.host, 'Habits')?.textContent).toContain(monday.title);
        expect(
          mounted.host.querySelector<HTMLButtonElement>(
            `button[aria-label="Not scheduled today: ${monday.title}"]`,
          )?.disabled,
        ).toBe(true);

        const toggle = mounted.host.querySelector<HTMLButtonElement>(
          `button[aria-label="Complete ${dueOpen.title} for today"]`,
        );
        await act(async () => {
          toggle!.click();
        });
        await waitForText(mounted.host, '2/2 done today');
      } finally {
        await mounted.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TodayView empty-state action (#197)', () => {
  it('opens a today-prefilled task editor from the agenda empty state', async () => {
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Nothing scheduled today');
    const agenda = sectionByTitle(mounted.host, "Today's agenda")!;
    expect(agenda.textContent).toContain('tap New task');
    expect(agenda.textContent).not.toContain('with C');
    expect(mounted.host.textContent).toContain('Nothing tomorrow');
    const button = Array.from(agenda.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === 'New task',
    )!;
    expect(button.className).toContain('bg-accent');
    await act(async () => button.click());
    const editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.kind).toBe('task');
    expect(editor.item?.start).toBe(todayKey());
    await mounted.unmount();
  });
});

describe('TodayView overdue triage (#163)', () => {
  const waitForLabel = waitForHabitToggle;
  const day = (offset: number) => formatISODate(addDays(new Date(), offset));

  async function waitUntil(check: () => boolean | Promise<boolean>): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      if (await check()) return;
    }
    throw new Error('condition never became true');
  }

  it('labels age, title opens editor, Done removes the row and decrements the count', async () => {
    const plain = createItem({
      kind: 'task',
      title: 'Triage plain',
      start: `${day(-1)}T09:00`,
      end: `${day(-1)}T10:00`,
      allDay: false,
    });
    await db.items.bulkPut([
      plain,
      createItem({ kind: 'task', title: 'Triage keep', start: day(-3) }),
      createItem({ kind: 'task', title: 'Today done', start: todayKey(), status: 'done' }),
      createItem({ kind: 'task', title: 'Today open', start: todayKey() }),
    ]);
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Overdue2');
    expect(mounted.host.textContent).toContain('Yesterday');
    expect(mounted.host.textContent).toContain('3d ago');

    const done = await waitForLabel(mounted.host, 'Mark Triage plain as done');
    expect(done.className).toContain('h-11');
    expect(done.className).toContain('min-w-11');
    const title = Array.from(mounted.host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === 'Triage plain',
    )!;
    expect(title.contains(done)).toBe(false);

    await act(async () => title.click());
    expect(useUiStore.getState().editor.open).toBe(true);
    expect(useUiStore.getState().editor.item?.id).toBe(plain.id);
    useUiStore.getState().closeEditor();

    await act(async () => done.click());
    await waitUntil(
      () =>
        sectionByTitle(mounted.host, 'Overdue')?.querySelector('h2')?.textContent === 'Overdue1' &&
        !sectionByTitle(mounted.host, 'Overdue')?.textContent?.includes('Triage plain'),
    );
    expect((await db.items.get(plain.id))?.occurrences[day(-1)]?.status).toBe('done');
    expect(mounted.host.textContent).toContain('1/2 done');
    expect(mounted.host.textContent).toContain('Completed (1)');
    await mounted.unmount();
  });

  it('Tomorrow on a recurring item shifts only that occurrence', async () => {
    const occKey = day(-3);
    const base = createItem({
      kind: 'task',
      title: 'Triage recur',
      start: `${occKey}T09:00`,
      allDay: false,
      recurrence: {
        freq: 'weekly',
        interval: 1,
        weekStartsOn: 1,
        byWeekday: [parseLocalDate(occKey)!.getDay()],
        exceptions: [],
        overrides: {},
      },
    });
    await db.items.bulkPut([base]);
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, '3d ago');
    await act(async () =>
      (await waitForLabel(mounted.host, 'Reschedule Triage recur to tomorrow')).click(),
    );
    await waitUntil(
      async () =>
        (await db.items.get(base.id))?.recurrence?.overrides?.[occKey]?.start === `${day(1)}T09:00`,
    );
    const stored = (await db.items.get(base.id))!;
    expect(stored.start).toBe(base.start);
    expect(stored.dueAt).toBe(base.dueAt);
    expect(stored.recurrence?.exceptions).toEqual([]);
    expect(Object.keys(stored.recurrence?.overrides ?? {})).toEqual([occKey]);
    const siblingDate = parseLocalDate(day(4))!;
    const sibling = expandOccurrences(stored, siblingDate, siblingDate);
    expect(sibling.map((o) => [o.occKey, o.start])).toEqual([[day(4), `${day(4)}T09:00`]]);
    await waitUntil(
      () =>
        !sectionByTitle(mounted.host, 'Overdue') &&
        !!sectionByTitle(mounted.host, 'Tomorrow')?.textContent?.includes('Triage recur'),
    );
    await mounted.unmount();
  });

  it('Today on a non-recurring item preserves time, duration and due offset', async () => {
    const item = createItem({
      kind: 'task',
      title: 'Triage plain today',
      start: `${day(-1)}T09:00`,
      end: `${day(-1)}T10:30`,
      dueAt: `${day(-1)}T17:00`,
      allDay: false,
    });
    await db.items.bulkPut([item]);
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Yesterday');
    await act(async () =>
      (await waitForLabel(mounted.host, 'Reschedule Triage plain today to today')).click(),
    );
    await waitUntil(async () => (await db.items.get(item.id))?.start === `${todayKey()}T09:00`);
    const stored = (await db.items.get(item.id))!;
    expect(stored.end).toBe(`${todayKey()}T10:30`);
    expect(stored.dueAt).toBe(`${todayKey()}T17:00`);
    await waitUntil(
      () =>
        !sectionByTitle(mounted.host, 'Overdue') &&
        !!sectionByTitle(mounted.host, "Today's agenda")?.textContent?.includes(
          'Triage plain today',
        ),
    );
    await mounted.unmount();
  });
});

describe('TodayView get-started checklist (#177)', () => {
  const btn = (host: HTMLElement, text: string) =>
    Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === text)!;
  async function poll(check: () => boolean | Promise<boolean>): Promise<void> {
    for (let i = 0; i < 200; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      if (await check()) return;
    }
    throw new Error('condition never became true');
  }
  const dismissedAt = async () =>
    (await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS)).onboardingDismissedAt ?? null;

  beforeEach(() => {
    useUiStore.getState().setQuickAddOpen(false);
    useUiStore.getState().closeEditor();
  });

  it('shows 3 wired actions on empty DB alongside the #197 empty-state CTA', async () => {
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Get started');
    expect(btn(mounted.host, 'Create first task')).toBeDefined();
    expect(btn(mounted.host, 'Try Quick Add')).toBeDefined();
    expect(btn(mounted.host, 'Load sample data')).toBeDefined();
    expect(
      mounted.host.querySelector('button[aria-label="Dismiss get started checklist"]'),
    ).not.toBeNull();
    expect(mounted.host.textContent).toContain('Nothing scheduled today');
    await act(async () => btn(mounted.host, 'Create first task').click());
    expect(useUiStore.getState().editor.open).toBe(true);
    expect(useUiStore.getState().editor.item?.kind).toBe('task');
    expect(useUiStore.getState().editor.item?.start).toBe(todayKey());
    useUiStore.getState().closeEditor();
    await act(async () => btn(mounted.host, 'Try Quick Add').click());
    expect(useUiStore.getState().quickAddOpen).toBe(true);
    await mounted.unmount();
  });

  it('loads sample data via the guarded loader and hides', async () => {
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Get started');
    await act(async () => btn(mounted.host, 'Load sample data').click());
    await poll(
      async () =>
        (await db.items.count()) > 0 && !mounted.host.textContent?.includes('Get started'),
    );
    expect(await settingsRepo.get(DEMO_SEED_KEY, null)).toMatchObject({
      seededAt: expect.any(Number),
    });
    await poll(async () => (await dismissedAt()) != null);
    await mounted.unmount();
  });

  it('dismiss persists across reload via settings flag', async () => {
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Get started');
    await act(async () =>
      mounted.host
        .querySelector<HTMLButtonElement>('button[aria-label="Dismiss get started checklist"]')!
        .click(),
    );
    await poll(async () => (await dismissedAt()) != null);
    await poll(() => !mounted.host.textContent?.includes('Get started'));
    await mounted.unmount();
    const remounted = await mount(<TodayView />);
    await poll(() => !remounted.host.textContent?.includes('Get started'));
    expect(await dismissedAt()).not.toBeNull();
    await remounted.unmount();
  });

  it('first created item hides it', async () => {
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Get started');
    await db.items.put(createItem({ kind: 'task', title: 'First ever', start: todayKey() }));
    await poll(() => !mounted.host.textContent?.includes('Get started'));
    await waitForText(mounted.host, 'First ever');
    await mounted.unmount();
  });

  it('existing-data user never sees it', async () => {
    await db.items.put(createItem({ kind: 'task', title: 'Existing task', start: todayKey() }));
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Existing task');
    expect(mounted.host.textContent).not.toContain('Get started');
    await mounted.unmount();
  });

  it('archived-only DB counts as not empty (hidden)', async () => {
    await db.items.put({
      ...createItem({ kind: 'task', title: 'Archived only', start: todayKey() }),
      archivedAt: Date.now(),
    });
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, 'Nothing scheduled today');
    await poll(() => !mounted.host.textContent?.includes('Get started'));
    await mounted.unmount();
  });
});

describe('WeeklyReview', () => {
  const NOW = Date.UTC(2024, 2, 15, 12);
  const STATS: WeeklyReviewStats = {
    thisWeek: { total: 4, done: 3, rate: 75 },
    lastWeek: { total: 4, done: 2, rate: 50 },
    delta: 25,
    streak: 3,
    bills: [{ currency: 'USD', due: 2, paid: 1, pct: 50 }],
    habitAdherence: { due: 2, done: 1, pct: 50 },
  };
  const props = (over: Partial<WeeklyReviewProps> = {}): WeeklyReviewProps => ({
    stats: STATS,
    carryOver: [],
    total: 0,
    listNames: new Map(),
    recent: [],
    now: NOW,
    onOpen: vi.fn(),
    ...over,
  });

  it('shows rate vs last week, delta, streak, per-currency bills and habits', async () => {
    const { host, unmount } = await mount(<WeeklyReview {...props()} />);
    const t = host.textContent ?? '';
    expect(t).toContain('3/4 · 75%');
    expect(t).toContain('Last week 2/4 · 50%');
    expect(t).toContain('+25pp');
    expect(t).toContain('3 day streak');
    expect(t).toContain('USD · 1/2 paid');
    expect(t).toContain('1/2 done');
    await unmount();
  });

  it('opens items from carry-over Open and recent-change rows', async () => {
    const carry = createItem({
      kind: 'task',
      title: 'Write report',
      start: '2024-03-10',
      listId: 'l1',
    });
    const recentItem = createItem({ kind: 'task', title: 'Pay rent' });
    const onOpen = vi.fn();
    const occs = expandOccurrences(
      carry,
      new Date('2024-03-10T00:00:00'),
      new Date('2024-03-10T00:00:00'),
    );
    expect(occs).toHaveLength(1);
    const p = props({
      carryOver: [occs[0]],
      total: 1,
      listNames: new Map([['l1', 'Work']]),
      recent: [
        {
          item: recentItem,
          entry: { field: 'Status', newValue: 'done', timestamp: NOW - 2 * 3_600_000 },
          label: 'Completed',
        },
      ],
      onOpen,
    });
    const { host, unmount } = await mount(<WeeklyReview {...p} />);
    expect(host.textContent).toContain('Task · Work · 1');
    expect(host.textContent).toContain('Completed “Pay rent”');
    expect(host.textContent).toContain('2h ago');
    const openBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="Open Task"]');
    await act(async () => openBtn?.click());
    expect(onOpen).toHaveBeenCalledWith(carry, '2024-03-10');
    const row = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Pay rent'),
    );
    await act(async () => row?.click());
    expect(onOpen).toHaveBeenCalledWith(recentItem);
    await unmount();
  });

  it('shows an honest empty state with no activity', async () => {
    const zero = { total: 0, done: 0, rate: 0 };
    const p = props({
      stats: {
        ...STATS,
        thisWeek: zero,
        lastWeek: zero,
        delta: 0,
        streak: 0,
        bills: [],
        habitAdherence: { due: 0, done: 0, pct: 0 },
      },
    });
    const { host, unmount } = await mount(<WeeklyReview {...p} />);
    expect(host.textContent).toContain('No activity yet');
    await unmount();
  });
});

describe('TodayView count habits (#70 Part B)', () => {
  const countHabit = (title: string, count = 2, todayStatus?: 'doing') => {
    const key = todayKey();
    const base = createItem({ kind: 'habit', title, start: key });
    (base.data as { target: { count: number; per: 'day' | 'week' | 'month' } }).target = {
      count: 3,
      per: 'day',
    };
    return {
      ...base,
      occurrences: todayStatus ? { [key]: { status: todayStatus, completedAt: null, count } } : {},
    };
  };
  const tapUntil = async (host: HTMLElement, label: string) => {
    for (let i = 0; i < 200; i++) {
      await act(async () => new Promise((r) => setTimeout(r, 5)));
      const b = host.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`);
      if (b) return b;
    }
    throw new Error(`never became ${label}`);
  };

  it('shows 2/3 in Today, taps to done then resets on tap-at-target (no 1/3 chrome on boolean)', async () => {
    const weekly = createItem({ kind: 'habit', title: `Yoga ${++habitSeq}`, start: todayKey() });
    (weekly.data as { target: { count: number; per: 'day' | 'week' | 'month' } }).target = {
      count: 3,
      per: 'week',
    };
    await db.items.bulkPut([countHabit(`Water ${++habitSeq}`, 2, 'doing'), weekly]);
    const mounted = await mount(<TodayView />);
    await waitForText(mounted.host, '2/3');
    expect(mounted.host.textContent).toContain('2/3');
    const btn = await tapUntil(mounted.host, `Water`);
    expect(btn.getAttribute('aria-label')).toContain('2 of 3 done today');
    expect(btn.getAttribute('aria-label')).toContain('tap to increment');
    await act(async () => btn.click());
    const doneBtn = await tapUntil(mounted.host, 'Reset 3/3');
    expect(doneBtn.getAttribute('aria-pressed')).toBe('true');
    await act(async () => doneBtn.click());
    expect((await tapUntil(mounted.host, 'Water')).getAttribute('aria-label')).toContain('0 of 3');
    expect(mounted.host.textContent).not.toContain('0/1');
    await mounted.unmount();
  });
});
