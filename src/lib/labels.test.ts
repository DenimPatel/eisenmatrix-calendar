import { describe, expect, it } from 'vitest';
import { WEEKDAY_LABELS, priorityBadgeClasses, statusClasses, weekdayLabels } from './labels';
import type { ItemStatus } from '@/types';

describe('weekdayLabels', () => {
  it('starts on Sunday when weekStartsOn is 0', () => {
    expect(weekdayLabels(0)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
  });

  it('starts on Monday when weekStartsOn is 1', () => {
    expect(weekdayLabels(1)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  });

  it('always returns seven labels and never mutates the source order', () => {
    expect(weekdayLabels(0)).toHaveLength(7);
    expect(weekdayLabels(1)).toHaveLength(7);
    expect([...WEEKDAY_LABELS]).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
  });
});

describe('statusClasses', () => {
  const statuses: ItemStatus[] = ['done', 'doing', 'cancelled', 'todo'];

  it('returns a distinct class string for every status', () => {
    const classes = statuses.map(statusClasses);
    expect(new Set(classes).size).toBe(statuses.length);
  });

  it('uses theme-aware semantic tokens on every status, with no dark: overrides', () => {
    for (const status of statuses) {
      expect(statusClasses(status)).not.toContain('dark:');
    }
    expect(statusClasses('todo')).toContain('bg-elevated');
    expect(statusClasses('todo')).toContain('text-muted');
    expect(statusClasses('cancelled')).toContain('line-through');
  });

  it('styles the done status with the success token', () => {
    expect(statusClasses('done')).toContain('bg-success-soft');
    expect(statusClasses('done')).toContain('text-success-fg');
    expect(statusClasses('done')).not.toContain('emerald');
  });

  it('styles the doing status with the accent2 token', () => {
    expect(statusClasses('doing')).toContain('bg-accent2-soft');
    expect(statusClasses('doing')).toContain('text-accent2-fg');
  });
});

describe('priorityBadgeClasses', () => {
  it('distinguishes high from low priority', () => {
    expect(priorityBadgeClasses('high')).not.toBe(priorityBadgeClasses('low'));
  });

  it('styles high priority with the danger token and low with accent2', () => {
    expect(priorityBadgeClasses('high')).toContain('bg-danger-soft');
    expect(priorityBadgeClasses('high')).toContain('text-danger-fg');
    expect(priorityBadgeClasses('low')).toContain('bg-accent2-soft');
  });

  it('uses semantic tokens for both priorities, with no dark: overrides', () => {
    expect(priorityBadgeClasses('high')).not.toContain('dark:');
    expect(priorityBadgeClasses('low')).not.toContain('dark:');
  });
});
