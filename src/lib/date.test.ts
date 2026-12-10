import { describe, expect, it } from 'vitest';
import {
  dateKeyOf,
  formatISODate,
  formatISODateTime,
  parseLocalDate,
  setTimeOnDateString,
  startOfWeek,
  stripTime,
  todayKey,
  withTime,
  clampDayOfMonth,
  firstDayOfISOWeek,
  calendarDaysBetween,
  dueCountdown,
  nextMonthRange,
  relativeDayLabel,
} from './date';

describe('date utils', () => {
  it('formats using local time, never UTC', () => {
    // 23:30 local on Jan 1 would roll to Jan 2 in UTC for negative offsets.
    const d = new Date(2024, 0, 1, 23, 30);
    expect(formatISODate(d)).toBe('2024-01-01');
    expect(formatISODateTime(d)).toBe('2024-01-01T23:30');
  });

  it('round-trips date and datetime strings', () => {
    expect(formatISODate(parseLocalDate('2024-03-09')!)).toBe('2024-03-09');
    const dt = parseLocalDate('2024-03-09T14:45')!;
    expect(formatISODateTime(dt)).toBe('2024-03-09T14:45');
  });

  it('starts weeks on Monday by default', () => {
    // 2024-01-03 is a Wednesday
    expect(formatISODate(startOfWeek(new Date(2024, 0, 3)))).toBe('2024-01-01');
    // Sunday belongs to the week that started the previous Monday
    expect(formatISODate(startOfWeek(new Date(2024, 0, 7)))).toBe('2024-01-01');
  });

  it('clamps day-of-month to valid month lengths', () => {
    expect(clampDayOfMonth(2024, 1, 31)).toBe(29); // Feb 2024 leap year
    expect(clampDayOfMonth(2023, 1, 31)).toBe(28);
    expect(clampDayOfMonth(2024, 3, 31)).toBe(30); // April
    expect(clampDayOfMonth(2024, 1, -1)).toBe(29); // last day
  });

  it('computes ISO week starts', () => {
    // Week 1 of 2024 starts Monday 2024-01-01
    expect(formatISODate(firstDayOfISOWeek(2024, 1))).toBe('2024-01-01');
  });

  it('computes calendar day deltas across DST', () => {
    expect(calendarDaysBetween(new Date(2024, 2, 8), new Date(2024, 2, 12))).toBe(4);
  });

  it('labels relative days and spans leap/year-rollover next months', () => {
    const today = new Date(2026, 5, 3);
    expect(relativeDayLabel('2026-06-03', today)).toBe('Today');
    expect(relativeDayLabel('2026-06-04', today)).toBe('Tomorrow');
    expect(relativeDayLabel('2026-06-07', today)).toBe('in 4 days');
    expect(relativeDayLabel('2026-05-28', today)).toBe('6 days overdue');
    const leap = nextMonthRange(new Date(2024, 0, 31));
    expect(formatISODate(leap.end)).toBe('2024-02-29');
    expect(formatISODate(nextMonthRange(new Date(2026, 11, 15)).end)).toBe('2027-01-31');
  });
});

describe('dateKeyOf', () => {
  it('returns a date-only string unchanged', () => {
    expect(dateKeyOf('2024-03-09')).toBe('2024-03-09');
  });

  it('truncates a datetime string to its local day', () => {
    expect(dateKeyOf('2024-03-09T23:30')).toBe('2024-03-09');
  });

  it('parses a non-ISO but parseable value locally', () => {
    expect(dateKeyOf('March 9, 2024')).toBe('2024-03-09');
  });

  it('returns null for an unparseable value or empty input', () => {
    expect(dateKeyOf('not a date')).toBeNull();
    expect(dateKeyOf('')).toBeNull();
    expect(dateKeyOf(null)).toBeNull();
    expect(dateKeyOf(undefined)).toBeNull();
  });
});

describe('time-of-day helpers', () => {
  it('withTime joins a date key and a clock time', () => {
    expect(withTime('2024-03-09', '14:45')).toBe('2024-03-09T14:45');
  });

  it('setTimeOnDateString replaces the time and keeps the day', () => {
    expect(setTimeOnDateString('2024-03-09', '14:45')).toBe('2024-03-09T14:45');
    expect(setTimeOnDateString('2024-03-09T08:00', '14:45')).toBe('2024-03-09T14:45');
  });

  it('setTimeOnDateString falls back to today for an unparseable value', () => {
    expect(setTimeOnDateString('nonsense', '14:45')).toBe(`${todayKey()}T14:45`);
  });

  it('stripTime reduces a value to its local day or null', () => {
    expect(stripTime('2024-03-09T14:45')).toBe('2024-03-09');
    expect(stripTime('2024-03-09')).toBe('2024-03-09');
    expect(stripTime('')).toBeNull();
    expect(stripTime(null)).toBeNull();
  });
});

describe('dueCountdown', () => {
  const today = new Date(2026, 0, 15, 23, 59);
  it('reports local days left, due today, and days overdue', () => {
    expect(dueCountdown('2026-01-27', today)).toEqual({ days: 12, label: '12d left' });
    expect(dueCountdown('2026-01-15T08:00', today)).toEqual({ days: 0, label: 'Due today' });
    expect(dueCountdown('2026-01-12', today)).toEqual({ days: -3, label: '3d overdue' });
  });
  it('returns null without a parseable dueAt (never invents one)', () => {
    expect(dueCountdown(null, today)).toBeNull();
    expect(dueCountdown(undefined, today)).toBeNull();
    expect(dueCountdown('', today)).toBeNull();
    expect(dueCountdown('not-a-date', today)).toBeNull();
  });
});
