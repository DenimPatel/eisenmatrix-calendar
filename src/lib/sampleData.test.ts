import { beforeEach, describe, expect, it } from 'vitest';
import { quadrantOf } from '@/domain/eisenhower';
import { goalProgress } from '@/domain/stats';
import { createItem } from '@/domain/itemFactory';
import { itemRepo, settingsRepo } from '@/db/repository';
import { db } from '@/db/schema';
import { formatISODate } from '@/lib/date';
import { DEMO_SEED_KEY, buildSampleItems, isDemoRequest, maybeSeedDemo } from './sampleData';

const NOW = new Date(2026, 0, 15, 12, 0, 0);
const key = (days: number): string => formatISODate(new Date(NOW.getTime() + days * 86_400_000));
beforeEach(async () => {
  await db.items.clear();
  await db.settings.clear();
});

describe('buildSampleItems', () => {
  it('spreads tasks across all quadrants with subtasks, one overdue and one due today', () => {
    const items = buildSampleItems(NOW);
    const tasks = items.filter((i) => i.kind === 'task' && !i.parentId);
    expect(tasks).toHaveLength(7);
    expect(new Set(tasks.map(quadrantOf))).toEqual(new Set(['q1', 'q2', 'q3', 'q4']));
    const withSub = tasks.filter(
      (t) => t.checklist.length > 0 || items.some((i) => i.parentId === t.id),
    );
    expect(withSub.length).toBeGreaterThanOrEqual(2);
    expect(
      tasks.some((t) => (t.dueAt ?? '') < key(0)) && tasks.some((t) => t.dueAt === key(0)),
    ).toBe(true);
  });

  it('includes habits, bills, a partially complete goal and a pinned note', () => {
    const items = buildSampleItems(NOW);
    const habits = items.filter((i) => i.kind === 'habit');
    expect(habits).toHaveLength(2);
    for (const habit of habits) {
      const keys = Object.keys(habit.occurrences).sort();
      const streak = (habit.data as { streak: { current: number } }).streak.current;
      expect(keys.length > 30 && keys[0] <= key(-80) && streak > 0).toBe(true);
    }
    const bills = items.filter((i) => i.kind === 'bill');
    expect(bills).toHaveLength(2);
    expect(bills.some((b) => b.recurrence?.freq === 'monthly')).toBe(true);
    expect(bills.some((b) => b.dueAt !== null && b.dueAt >= key(0) && b.dueAt <= key(7))).toBe(
      true,
    );
    const goal = items.find((i) => i.kind === 'goal')!;
    const milestones = items.filter((i) => i.parentId === goal.id);
    expect(milestones).toHaveLength(3);
    expect(goalProgress(goal, milestones).percent).toBe(33);
    const notes = items.filter((i) => i.kind === 'note');
    expect(notes.length >= 2 && notes.some((n) => (n.data as { pinned: boolean }).pinned)).toBe(
      true,
    );
  });

  it('uses stable demo ids and dates relative to the given day', () => {
    const items = buildSampleItems(NOW);
    const ids = items.map((i) => i.id);
    expect(buildSampleItems(NOW).map((i) => i.id)).toEqual(ids);
    expect(ids.every((id) => id.startsWith('demo-'))).toBe(true);
    expect(items.find((i) => i.id === 'demo-finish-q1-report')?.dueAt).toBe('2026-01-13');
    expect(buildSampleItems(new Date(2026, 5, 1)).some((i) => i.dueAt === '2026-06-01')).toBe(true);
  });
});

describe('maybeSeedDemo', () => {
  it.each([
    ['?demo=1', true],
    ['?demo=1#/today', true],
    ['#/?demo=1', true],
    ['?demo=0', false],
    ['', false],
  ])('isDemoRequest(%s) is %s', (url, expected) => expect(isDemoRequest(url)).toBe(expected));

  it('seeds an empty database once and never duplicates', async () => {
    expect(await maybeSeedDemo('?demo=1')).toBe(true);
    const count = await itemRepo.count();
    expect(count).toBe(buildSampleItems(NOW).length);
    expect(await maybeSeedDemo('?demo=1')).toBe(false);
    expect(await itemRepo.count()).toBe(count);
  });

  it('is a no-op without the parameter, with real items, or when guarded', async () => {
    expect(await maybeSeedDemo('?other=1')).toBe(false);
    await itemRepo.create(createItem({ kind: 'task', title: 'Real task' }));
    expect(await maybeSeedDemo('?demo=1')).toBe(false);
    expect((await itemRepo.all()).map((i) => i.title)).toEqual(['Real task']);
    await db.items.clear();
    await settingsRepo.set(DEMO_SEED_KEY, { seededAt: 1 });
    expect(await maybeSeedDemo('?demo=1')).toBe(false);
    expect(await itemRepo.count()).toBe(0);
  });
});
