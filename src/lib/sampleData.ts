import { createItem } from '@/domain/itemFactory';
import { habitStreak } from '@/domain/stats';
import { itemRepo, settingsRepo } from '@/db/repository';
import { addDays, formatISODate } from '@/lib/date';
import type { ChecklistEntry, Item, OccurrenceState, Priority } from '@/types';

export const DEMO_SEED_KEY = 'demoSeeded.v1';
const at = (now: Date, days: number): string => formatISODate(addDays(now, days));
const demo = (slug: string): string => `demo-${slug}`;

function item(slug: string, options: Parameters<typeof createItem>[0]): Item {
  return { ...createItem({ tags: ['demo'], ...options }), id: demo(slug) } as Item;
}
function checklist(slug: string, texts: string[], doneCount = 0): ChecklistEntry[] {
  return texts.map((text, i) => ({ id: `${demo(slug)}-check-${i}`, text, done: i < doneCount }));
}
function history(now: Date, keep: (d: number) => boolean): Record<string, OccurrenceState> {
  const occurrences: Record<string, OccurrenceState> = {};
  for (let d = 83; d >= 0; d -= 1) {
    if (keep(d))
      occurrences[at(now, -d)] = { status: 'done', completedAt: now.getTime() - d * 86_400_000 };
  }
  return occurrences;
}

type TaskSpec = [string, string, Priority, Priority, number];
const TASK_SPECS: TaskSpec[] = [
  ['finish-q1-report', 'Finish quarterly report', 'high', 'high', -2],
  ['submit-proposal', 'Submit project proposal', 'high', 'high', 0],
  ['plan-next-quarter', 'Plan next quarter', 'low', 'high', 5],
  ['book-dentist', 'Book dentist appointment', 'low', 'high', 12],
  ['reply-to-invoices', 'Reply to invoice emails', 'high', 'low', 0],
  ['water-plants', 'Water the plants', 'high', 'low', 1],
  ['clear-notifications', 'Clear notification backlog', 'low', 'low', 3],
];
const CHECKS: Record<string, ChecklistEntry[]> = {
  'submit-proposal': checklist('submit-proposal', ['Draft outline', 'Review budget'], 1),
  'finish-q1-report': checklist('finish-q1-report', ['Collect figures']),
};

export function buildSampleItems(now: Date = new Date()): Item[] {
  const tasks = TASK_SPECS.map(([slug, title, urgency, importance, offset]) =>
    item(slug, {
      kind: 'task',
      title,
      urgency,
      importance,
      start: at(now, offset),
      checklist: CHECKS[slug],
    }),
  );
  const subtasks = (
    [
      ['draft-outline', 'Draft outline'],
      ['review-budget', 'Review budget'],
    ] as [string, string][]
  ).map(([slug, title]) => item(slug, { kind: 'task', title, parentId: demo('submit-proposal') }));
  const habit = (slug: string, title: string, keep: (d: number) => boolean): Item => {
    const base = item(slug, { kind: 'habit', title, start: at(now, -83) });
    const w = { ...base, occurrences: history(now, keep) } as Item;
    return { ...w, data: { ...w.data, streak: habitStreak(w, now) } } as Item;
  };
  const habits = [
    habit('morning-run', 'Morning run', (d) => d < 5 || d % 7 !== 6),
    habit('read-30-minutes', 'Read 30 minutes', (d) => d < 3 || [0, 2, 4].includes(d % 7)),
  ];
  const monthly: Item['recurrence'] = {
    freq: 'monthly',
    interval: 1,
    byMonthDay: [now.getDate()],
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
  };
  const bills = (
    [
      ['electric-bill', 'Electric bill', 3, 86.4, 'City Power', false, false],
      ['rent-bill', 'Rent', 10, 1450, 'Landlord', true, true],
    ] as [string, string, number, number, string, boolean, boolean][]
  ).map(([slug, title, days, amount, payee, autopay, isMonthly]) => {
    const base = item(slug, {
      kind: 'bill',
      title,
      start: at(now, days),
      recurrence: isMonthly ? monthly : null,
    });
    return { ...base, data: { amount, currency: 'USD', payee, autopay, payments: {} } } as Item;
  });
  const goalBase = item('run-10k', { kind: 'goal', title: 'Run a 10k', dueAt: at(now, 60) });
  const goal = {
    ...goalBase,
    data: {
      metric: { type: 'checklist' as const },
      horizon: 'quarter' as const,
      why: 'Run a 10k.',
    },
  } as Item;
  const milestones = ['Run 5k in under 35 minutes', 'Run 8k comfortably', 'Complete a 10k'].map(
    (title, i) => ({
      ...item(`milestone-${i + 1}`, {
        kind: 'task',
        title,
        parentId: goal.id,
        status: i === 0 ? 'done' : 'todo',
      }),
      completedAt: i === 0 ? now.getTime() : null,
    }),
  ) as Item[];
  const noteSpecs: [string, string, string, boolean][] = [
    ['welcome', 'Welcome', 'Sample data. Reset in Settings to start fresh.', true],
    ['packing', 'Trip packing ideas', 'Charger, layers, and the small notebook.', false],
    ['reading', 'Books to read next', 'A novel, a biography, and one practical guide.', false],
  ];
  const notes = noteSpecs.map(([slug, title, body, pinned]) =>
    item(slug, { kind: 'note', title, notes: body, data: { pinned } }),
  );
  return [...tasks, ...subtasks, ...habits, ...bills, goal, ...milestones, ...notes];
}

/** True when the URL carries `demo=1` in the search or hash-router query. */
export function isDemoRequest(url: string): boolean {
  return /[?&#]demo=1(?:&|#|$)/.test(url);
}

/** Loads sample items (stable demo IDs replace on repeat) and marks the seed. Returns count. */
export async function loadSampleData(): Promise<number> {
  const sample = buildSampleItems();
  await itemRepo.createMany(sample);
  await settingsRepo.set(DEMO_SEED_KEY, { seededAt: Date.now() });
  return sample.length;
}

/**
 * Seeds sample data once for `?demo=1` links: only when the guard flag is
 * unset and no items exist, so real data is never overwritten. Stable IDs
 * make a repeat write a no-op replacement. Returns true when it seeded.
 */
export async function maybeSeedDemo(searchOrUrl?: string): Promise<boolean> {
  const url =
    searchOrUrl ??
    (typeof window !== 'undefined' ? window.location.search + window.location.hash : '');
  if (!isDemoRequest(url)) return false;
  if (await settingsRepo.get(DEMO_SEED_KEY, null)) return false;
  if ((await itemRepo.count()) > 0) return false;
  await loadSampleData();
  return true;
}
