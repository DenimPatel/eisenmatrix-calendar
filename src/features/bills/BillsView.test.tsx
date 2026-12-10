// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BillsView } from './BillsView';
import { db } from '@/db/schema';
import { itemRepo } from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import { addDays, formatISODate, todayKey } from '@/lib/date';
import { formatMoney } from '@/lib/money';
import { useUiStore } from '@/store/useUiStore';

interface Mounted {
  host: HTMLElement;
  root: Root;
}

async function mountBills(): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<BillsView />);
  });
  return { host, root };
}

async function unmount({ host, root }: Mounted): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

async function waitForPaidToggle(host: HTMLElement, label: string): Promise<HTMLButtonElement> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (button) return button;
  }
  throw new Error(`bill toggle never became ${label}`);
}

const keyOffset = (days: number) => formatISODate(addDays(new Date(), days));

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (check()) return;
  }
  throw new Error(`condition never met: ${label}`);
}

function section(host: HTMLElement, title: string): HTMLElement | undefined {
  return [...host.querySelectorAll<HTMLElement>('section')].find(
    (s) => s.querySelector('h2')?.textContent === title,
  );
}

function statText(host: HTMLElement, label: string): string | undefined {
  const card = [...host.querySelectorAll<HTMLElement>('div.card')].find(
    (c) => c.querySelector('div')?.textContent === label,
  );
  return card?.textContent.replace(label, '').trim();
}

async function seedBill(
  title: string,
  start: string,
  amount = 100,
  paid = false,
  currency = 'USD',
): Promise<void> {
  await itemRepo.create(
    createItem({
      kind: 'bill',
      title,
      start,
      data: {
        amount,
        currency,
        payee: title,
        payments: paid ? { [start]: { paidAt: Date.now(), amount } } : {},
      },
    }),
  );
}

beforeEach(async () => {
  await db.items.clear();
  await db.settings.clear();
  useUiStore.setState({ toasts: [], undoStack: [] });
});

afterAll(async () => {
  await db.delete();
});

describe('BillsView paid toggle', () => {
  it('exposes aria-pressed reflecting the occurrence payment and updates after toggling', async () => {
    await itemRepo.create(
      createItem({
        kind: 'bill',
        title: 'Rent',
        start: todayKey(),
        data: { amount: 100, payee: 'Landlord' },
      }),
    );
    const mounted = await mountBills();

    const before = await waitForPaidToggle(mounted.host, 'Mark paid');
    expect(before.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      before.click();
    });

    const after = await waitForPaidToggle(mounted.host, 'Mark unpaid');
    expect(after.getAttribute('aria-pressed')).toBe('true');
    await unmount(mounted);
  });
});

describe('BillsView overdue section (#118)', () => {
  it('shows an unpaid bill due 3 days ago in Overdue and only the future bill in Upcoming', async () => {
    await seedBill('PastBill', keyOffset(-3));
    await seedBill('FutureBill', keyOffset(5), 50);
    const mounted = await mountBills();

    await waitFor(() => section(mounted.host, 'Overdue') !== undefined, 'Overdue section');
    const overdue = section(mounted.host, 'Overdue')!;
    const upcoming = section(mounted.host, 'Upcoming (60 days)')!;
    expect(overdue.textContent).toContain('PastBill');
    expect(overdue.textContent).toContain(keyOffset(-3));
    expect(overdue.querySelector('button[aria-label="Mark paid"]')).not.toBeNull();
    expect(upcoming.textContent).toContain('FutureBill');
    expect(upcoming.textContent).not.toContain('PastBill');
    await unmount(mounted);
  });

  it('paying an in-month overdue bill updates Paid/Remaining consistently', async () => {
    const now = new Date();
    const onFirst = now.getDate() === 1;
    const dueKey = onFirst
      ? todayKey()
      : formatISODate(new Date(now.getFullYear(), now.getMonth(), 1));
    await seedBill('InMonthBill', dueKey);
    const mounted = await mountBills();

    await waitFor(
      () => statText(mounted.host, 'Remaining') === formatMoney(100, 'USD'),
      'Remaining formatted 100 USD',
    );
    const paySectionTitle = onFirst ? 'Upcoming (60 days)' : 'Overdue';
    await waitFor(
      () =>
        section(mounted.host, paySectionTitle)?.querySelector('button[aria-label="Mark paid"]') !==
          null && section(mounted.host, paySectionTitle) !== undefined,
      'pay toggle for in-month bill',
    );
    const toggle = section(mounted.host, paySectionTitle)!.querySelector<HTMLButtonElement>(
      'button[aria-label="Mark paid"]',
    )!;
    await act(async () => {
      toggle.click();
    });

    await waitFor(
      () =>
        statText(mounted.host, 'Paid') === formatMoney(100, 'USD') &&
        statText(mounted.host, 'Remaining') === formatMoney(0, 'USD'),
      'Paid/Remaining after paying overdue',
    );
    await waitFor(() => section(mounted.host, 'Overdue') === undefined, 'Overdue cleared');
    await unmount(mounted);
  });

  it('pins the cross-month rule: previous-month overdue is in Overdue but not month totals', async () => {
    const now = new Date();
    const prevMonthLastDay = formatISODate(new Date(now.getFullYear(), now.getMonth(), 0));
    await seedBill('PrevMonthBill', prevMonthLastDay, 70);
    const mounted = await mountBills();

    await waitFor(
      () => section(mounted.host, 'Overdue')?.textContent.includes('PrevMonthBill') ?? false,
      'cross-month overdue row',
    );
    expect(statText(mounted.host, 'This month')).toBe('—');
    expect(statText(mounted.host, 'Remaining')).toBe('—');
    await unmount(mounted);
  });

  it('All bills cards show the next due date and paid state of that occurrence', async () => {
    const future = keyOffset(5);
    const paidKey = keyOffset(6);
    const past = keyOffset(-3);
    await seedBill('CardBill', future, 40);
    await seedBill('PaidBill', paidKey, 60, true);
    await seedBill('OldBill', past, 30);
    const mounted = await mountBills();

    await waitFor(
      () => section(mounted.host, 'All bills')?.textContent.includes(`Next due ${future}`) ?? false,
      'next due date on All bills card',
    );
    const card = (title: string) =>
      [...section(mounted.host, 'All bills')!.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(title),
      );
    expect(card('CardBill')?.textContent).toContain(`Next due ${future}`);
    expect(card('CardBill')?.textContent).toContain('Unpaid');
    expect(card('PaidBill')?.textContent).toContain(`Next due ${paidKey}`);
    expect(card('PaidBill')?.textContent).toContain('Paid');
    expect(card('PaidBill')?.textContent).not.toContain('Unpaid');
    expect(card('OldBill')?.textContent).toContain(`Last due ${past}`);
    expect(card('OldBill')?.textContent).toContain('Unpaid');
    await unmount(mounted);
  });

  it('omits the Overdue section when nothing is overdue and keeps the empty state with no bills', async () => {
    await seedBill('FutureOnly', keyOffset(5), 10);
    const mounted = await mountBills();
    await waitFor(
      () =>
        section(mounted.host, 'Upcoming (60 days)')?.textContent.includes('FutureOnly') ?? false,
      'upcoming bill',
    );
    expect(section(mounted.host, 'Overdue')).toBeUndefined();
    await unmount(mounted);

    await db.items.clear();
    const empty = await mountBills();
    await waitFor(() => empty.host.textContent?.includes('No bills yet') ?? false, 'empty state');
    expect(section(empty.host, 'Overdue')).toBeUndefined();
    await unmount(empty);
  });
});

describe('BillsView per-currency totals (#152)', () => {
  it('renders formatted per-currency lines and never sums across currencies', async () => {
    await seedBill('UsdBill', todayKey(), 100, true, 'USD');
    await seedBill('EurBill', todayKey(), 50, false, 'EUR');
    await seedBill('JpyBill', todayKey(), 1000, false, 'JPY');
    const mounted = await mountBills();

    await waitFor(
      () => statText(mounted.host, 'This month')?.includes(formatMoney(1000, 'JPY')) ?? false,
      'mixed-currency totals',
    );
    const thisMonth = statText(mounted.host, 'This month') ?? '';
    expect(thisMonth).toContain(formatMoney(100, 'USD'));
    expect(thisMonth).toContain(formatMoney(50, 'EUR'));
    expect(thisMonth).toContain(formatMoney(1000, 'JPY'));
    expect(thisMonth).not.toContain(formatMoney(1150, 'USD'));
    expect(statText(mounted.host, 'Paid')).toContain(formatMoney(100, 'USD'));
    expect(statText(mounted.host, 'Paid')).toContain(formatMoney(0, 'EUR'));
    expect(statText(mounted.host, 'Remaining')).toContain(formatMoney(0, 'USD'));
    expect(statText(mounted.host, 'Remaining')).toContain(formatMoney(50, 'EUR'));
    expect(statText(mounted.host, 'Remaining')).toContain(formatMoney(1000, 'JPY'));
    await unmount(mounted);
  });
});
