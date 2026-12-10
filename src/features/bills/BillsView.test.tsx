// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BillsView } from './BillsView';
import { db } from '@/db/schema';
import { itemRepo } from '@/db/repository';
import { createItem } from '@/domain/itemFactory';
import { recordBillPayment } from '@/domain/itemActions';
import { addDays, formatDisplayDate, formatISODate, nextMonthRange, todayKey } from '@/lib/date';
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
  autopay = false,
) {
  const item = createItem({
    kind: 'bill',
    title,
    start,
    data: {
      amount,
      currency,
      payee: title,
      autopay,
      payments: paid ? { [start]: { paidAt: Date.now(), amount } } : {},
    },
  });
  await itemRepo.create(item);
  return item;
}

async function paymentOf(id: string, occKey: string) {
  const stored = await itemRepo.get(id);
  return stored?.kind === 'bill' ? stored.data.payments[occKey] : undefined;
}

async function waitForPaymentEditor(host: HTMLElement): Promise<void> {
  await waitFor(
    () => host.querySelector('[aria-label="Payment amount"]') !== null,
    'payment editor',
  );
}

async function setPaymentAmount(host: HTMLElement, value: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('[aria-label="Payment amount"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function clickButtonText(host: HTMLElement, text: string): Promise<void> {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === text)!;
  await act(async () => {
    button.click();
  });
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
    await waitForPaymentEditor(mounted.host);
    await clickButtonText(mounted.host, 'Confirm payment');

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
    await waitForPaymentEditor(mounted.host);
    await clickButtonText(mounted.host, 'Confirm payment');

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

describe('BillsView recorded payment amounts (#155)', () => {
  it('stores partial/autopay amounts, shows Paid X of Y, totals use recorded amounts', async () => {
    const key = todayKey();
    const partial = await seedBill('PartialBill', key, 100);
    const auto = await seedBill('AutoBill', key, 80, false, 'USD', true);
    const mounted = await mountBills();
    const toggle = await waitForPaidToggle(mounted.host, 'Mark paid');
    await act(async () => toggle.click());
    await waitForPaymentEditor(mounted.host);
    await setPaymentAmount(mounted.host, '40');
    await clickButtonText(mounted.host, 'Confirm payment');
    const partly = `Partly paid: Paid ${formatMoney(40, 'USD')} of ${formatMoney(100, 'USD')}`;
    await waitFor(
      () => section(mounted.host, 'Upcoming (60 days)')?.textContent.includes(partly) ?? false,
      'partly paid row',
    );
    expect((await paymentOf(partial.id, key))?.amount).toBe(40);
    // The same payment marks the calendar occurrence done, so its card reads checked (#161).
    expect((await itemRepo.get(partial.id))?.occurrences[key]).toMatchObject({ status: 'done' });
    const autoToggle = await waitForPaidToggle(mounted.host, 'Confirm autopay');
    await act(async () => autoToggle.click());
    await waitForPaymentEditor(mounted.host);
    await clickButtonText(mounted.host, 'Confirm autopay');
    await waitFor(
      () =>
        statText(mounted.host, 'Paid') === formatMoney(120, 'USD') &&
        statText(mounted.host, 'Remaining') === formatMoney(60, 'USD'),
      'totals from recorded amounts',
    );
    expect((await paymentOf(auto.id, key))?.amount).toBe(80);
    await recordBillPayment(partial, key, 140);
    expect((await paymentOf(partial.id, key))?.amount).toBe(140);
    await unmount(mounted);
  });

  it('writes nothing on cancel or ≤0/NaN amounts', async () => {
    const key = todayKey();
    const bill = await seedBill('CancelBill', key, 100);
    const mounted = await mountBills();
    const toggle = await waitForPaidToggle(mounted.host, 'Mark paid');
    await act(async () => toggle.click());
    await waitForPaymentEditor(mounted.host);
    await clickButtonText(mounted.host, 'Cancel');
    expect(await paymentOf(bill.id, key)).toBeUndefined();
    const again = await waitForPaidToggle(mounted.host, 'Mark paid');
    await act(async () => again.click());
    await waitForPaymentEditor(mounted.host);
    await setPaymentAmount(mounted.host, '0');
    await clickButtonText(mounted.host, 'Confirm payment');
    expect(await paymentOf(bill.id, key)).toBeUndefined();
    await setPaymentAmount(mounted.host, '');
    await clickButtonText(mounted.host, 'Confirm payment');
    expect(await recordBillPayment(bill, key, Number.NaN)).toBe(false);
    expect(await paymentOf(bill.id, key)).toBeUndefined();
    await unmount(mounted);
  });
});

describe('BillsView empty-state action (#197)', () => {
  it('opens a today-prefilled bill editor from the empty state', async () => {
    useUiStore.getState().closeEditor();
    const mounted = await mountBills();
    await waitFor(() => mounted.host.textContent?.includes('No bills yet') ?? false, 'empty');
    expect(mounted.host.textContent).toContain('Tap New bill');
    const buttons = [...mounted.host.querySelectorAll('button')].filter(
      (b) => b.textContent?.trim() === 'New bill',
    );
    expect(buttons).toHaveLength(2);
    expect(buttons[1].className).toContain('bg-accent');
    await act(async () => buttons[1].click());
    const editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.kind).toBe('bill');
    expect(editor.item?.start).toBe(todayKey());
    await unmount(mounted);
  });
});
describe('BillsView forecast and grouped Upcoming (#158)', () => {
  it('shows per-currency forecast cards and Today/This week/Later labels', async () => {
    const nm = formatISODate(nextMonthRange(new Date()).start);
    const d = (n: number) => formatDisplayDate(addDays(new Date(), n));
    await seedBill('TodayBill', keyOffset(0), 100, false, 'USD');
    await seedBill('WeekBill', keyOffset(1), 50, false, 'EUR');
    await seedBill('LaterBill', keyOffset(20), 30, false, 'USD');
    await seedBill('OldBill', keyOffset(-2), 40, false, 'EUR');
    await seedBill('NextMonthBill', nm, 700, false, 'JPY');
    const mounted = await mountBills();
    await waitFor(
      () => statText(mounted.host, 'Next 30 days')?.includes(formatMoney(130, 'USD')) ?? false,
      'next-30 forecast',
    );
    expect(statText(mounted.host, 'Next 30 days')).toContain(formatMoney(50, 'EUR'));
    expect(statText(mounted.host, 'Next month')).toContain(formatMoney(700, 'JPY'));
    expect(statText(mounted.host, 'Overdue total')).toBe(formatMoney(40, 'EUR'));
    const upcoming = section(mounted.host, 'Upcoming (60 days)')!;
    const heads = [...upcoming.querySelectorAll('h3')].map((h) => h.textContent);
    expect(heads).toEqual(['Today', 'This week', 'Later']);
    expect(upcoming.textContent).toContain(`${d(0)} · Today`);
    expect(upcoming.textContent).toContain(`${d(1)} · Tomorrow`);
    expect(upcoming.textContent).not.toContain(keyOffset(1));
    await unmount(mounted);
  });
});
