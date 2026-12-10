// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecurrenceEditor } from './RecurrenceEditor';
import type { RecurrenceRule } from '@/types';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function weeklyRule(byWeekday?: number[]): RecurrenceRule {
  return {
    freq: 'weekly',
    interval: 1,
    weekStartsOn: 1,
    ...(byWeekday ? { byWeekday } : {}),
    exceptions: [],
    overrides: {},
  };
}

function yearlyRule(patch?: Partial<RecurrenceRule>): RecurrenceRule {
  return {
    freq: 'yearly',
    interval: 1,
    byMonth: [2],
    byMonthDay: [29],
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
    ...patch,
  };
}

async function mount(node: React.ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(node);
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

function weekdayButtons(host: HTMLElement): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'));
}

function monthButtons(host: HTMLElement): HTMLButtonElement[] {
  // Yearly mounts render no weekday picker, so every aria-pressed button is a month.
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'));
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('RecurrenceEditor weekday picker', () => {
  it('exposes aria-pressed and a full weekday name per day', async () => {
    // Monday start: the default selection mirrors the start day.
    const mounted = await mount(
      <RecurrenceEditor
        value={weeklyRule()}
        start="2026-07-13T09:00"
        weekStartsOn={1}
        onChange={() => {}}
      />,
    );

    const buttons = weekdayButtons(mounted.host);
    expect(buttons).toHaveLength(7);
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Sunday',
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
    ]);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
    ]);
    await mounted.unmount();
  });

  it('toggles a day through aria-pressed and reports the new rule', async () => {
    const onChange = vi.fn();
    const mounted = await mount(
      <RecurrenceEditor
        value={weeklyRule([1])}
        start="2026-07-13T09:00"
        weekStartsOn={1}
        onChange={onChange}
      />,
    );

    const wednesday = weekdayButtons(mounted.host)[3];
    expect(wednesday.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      wednesday.click();
    });

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ byWeekday: [1, 3] }));
    await mounted.unmount();
  });

  it('disables the sole selected weekday and preserves it on save', async () => {
    const onChange = vi.fn();
    const rule = weeklyRule([1]);
    const mounted = await mount(
      <RecurrenceEditor
        value={rule}
        start="2026-07-13T09:00"
        weekStartsOn={1}
        onChange={onChange}
      />,
    );

    const buttons = weekdayButtons(mounted.host);
    expect(buttons[1].disabled).toBe(true);
    expect(buttons.filter((b) => b.disabled)).toHaveLength(1);
    expect(mounted.host.textContent).toContain('At least one day must stay selected.');
    await act(async () => {
      buttons[1].click();
    });
    const saved = onChange.mock.calls.at(-1)?.[0] ?? rule;
    expect(saved.byWeekday).toEqual([1]);
    await mounted.unmount();
  });

  it('renders the series weekday as selected for an empty byWeekday', async () => {
    const onChange = vi.fn();
    const mounted = await mount(
      <RecurrenceEditor
        value={weeklyRule([])}
        start="2026-07-13T09:00"
        weekStartsOn={1}
        onChange={onChange}
      />,
    );

    const buttons = weekdayButtons(mounted.host);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
    ]);
    await act(async () => {
      buttons[3].click();
    });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ byWeekday: [1, 3] }));
    await mounted.unmount();
  });

  it('Reset (skipped) clears only exceptions and keeps overrides', async () => {
    const onChange = vi.fn();
    const overrides = { '2026-07-27': { title: 'Retitled', start: '2026-07-27T10:00' } };
    const mounted = await mount(
      <RecurrenceEditor
        value={{ ...weeklyRule([1]), exceptions: ['2026-07-20'], overrides }}
        start="2026-07-13T09:00"
        weekStartsOn={1}
        onChange={onChange}
      />,
    );

    const reset = Array.from(mounted.host.querySelectorAll('button')).find(
      (b) => b.textContent === 'Reset',
    );
    expect(reset).toBeDefined();
    await act(async () => {
      reset?.click();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].exceptions).toEqual([]);
    expect(onChange.mock.calls[0][0].overrides).toEqual(overrides);
    await mounted.unmount();
  });
});

describe('RecurrenceEditor yearly picker', () => {
  it('shows byMonth and byMonthDay for a Feb 29 yearly rule', async () => {
    const onChange = vi.fn();
    const rule = yearlyRule();
    const mounted = await mount(
      <RecurrenceEditor value={rule} start="2024-02-29" weekStartsOn={1} onChange={onChange} />,
    );

    const months = monthButtons(mounted.host);
    expect(months).toHaveLength(12);
    expect(months[0].getAttribute('aria-label')).toBe('January');
    expect(months[11].getAttribute('aria-label')).toBe('December');
    expect(months[1].getAttribute('aria-pressed')).toBe('true');
    expect(months.filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(1);

    const dayInput = mounted.host.querySelector<HTMLInputElement>('input[type="number"][max="31"]');
    expect(dayInput?.value).toBe('29');
    expect(mounted.host.textContent).toContain('Last day of month');
    expect(mounted.host.textContent).toContain('In months');
    expect(months[1].disabled).toBe(true);
    await act(async () => {
      months[1].click();
    });
    const saved = onChange.mock.calls.at(-1)?.[0] ?? rule;
    expect(saved.byMonth).toEqual([2]);
    await mounted.unmount();
  });

  it('round-trips edited month and day through onChange without resetting other fields', async () => {
    const onChange = vi.fn();
    const rule = yearlyRule({
      count: 10,
      exceptions: ['2025-02-28'],
      overrides: { '2024-02-29': { title: 'Keep' } },
    });
    const mounted = await mount(
      <RecurrenceEditor value={rule} start="2024-02-29" weekStartsOn={1} onChange={onChange} />,
    );

    // Add March (month 3) alongside February.
    const march = monthButtons(mounted.host).find((b) => b.getAttribute('aria-label') === 'March')!;
    expect(march.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      march.click();
    });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ freq: 'yearly', byMonth: [2, 3], byMonthDay: [29], count: 10 }),
    );
    expect(onChange.mock.calls.at(-1)?.[0].exceptions).toEqual(['2025-02-28']);
    expect(onChange.mock.calls.at(-1)?.[0].overrides).toEqual(rule.overrides);

    // Change the day 29 -> 15.
    onChange.mockClear();
    const dayInput = mounted.host.querySelector<HTMLInputElement>(
      'input[type="number"][max="31"]',
    )!;
    await act(async () => {
      setInputValue(dayInput, '15');
    });
    expect(onChange.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ freq: 'yearly', byMonth: [2], byMonthDay: [15] }),
    );
    await mounted.unmount();
  });

  it('shows the start month/day as selected when byMonth/byMonthDay are unset', async () => {
    const onChange = vi.fn();
    const mounted = await mount(
      <RecurrenceEditor
        value={{ freq: 'yearly', interval: 1, weekStartsOn: 1, exceptions: [], overrides: {} }}
        start="2025-06-15"
        weekStartsOn={1}
        onChange={onChange}
      />,
    );

    const months = monthButtons(mounted.host);
    expect(months[5].getAttribute('aria-pressed')).toBe('true');
    expect(months.filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
    const dayInput = mounted.host.querySelector<HTMLInputElement>('input[type="number"][max="31"]');
    expect(dayInput?.value).toBe('15');

    const july = months.find((b) => b.getAttribute('aria-label') === 'July')!;
    await act(async () => {
      july.click();
    });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ byMonth: [6, 7] }));
    await mounted.unmount();
  });

  it('sets and clears last-day (-1) for a yearly rule', async () => {
    const onChange = vi.fn();
    const start = '2024-01-31';
    const mounted = await mount(
      <RecurrenceEditor value={yearlyRule()} start={start} weekStartsOn={1} onChange={onChange} />,
    );

    const lastDayOf = (host: HTMLElement) =>
      Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find((input) =>
        input.closest('label')?.textContent?.includes('Last day of month'),
      )!;

    const lastDay = lastDayOf(mounted.host);
    expect(lastDay.checked).toBe(false);
    await act(async () => {
      lastDay.click();
    });
    expect(onChange.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ freq: 'yearly', byMonthDay: [-1] }),
    );
    await mounted.unmount();

    // Parent re-renders with the saved -1 rule; clearing it restores the start day.
    const onChange2 = vi.fn();
    const remounted = await mount(
      <RecurrenceEditor
        value={yearlyRule({ byMonthDay: [-1] })}
        start={start}
        weekStartsOn={1}
        onChange={onChange2}
      />,
    );
    const checkedLastDay = lastDayOf(remounted.host);
    expect(checkedLastDay.checked).toBe(true);
    await act(async () => {
      checkedLastDay.click();
    });
    expect(onChange2.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ freq: 'yearly', byMonthDay: [31] }),
    );
    await remounted.unmount();
  });
});
