// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/db/schema';
import { reminderFailureRepo, reminderLogRepo } from '@/db/repository';
import { createItem, normalizeItem } from '@/domain/itemFactory';
import { expandOccurrences } from '@/domain/recurrence';
import type { Toast } from '@/store/useUiStore';
import type { Item } from '@/types';
import { DIGEST_TAG, deliver, deliverDigest, maskNotification, undeliveredCount } from './delivery';
import type { AppNotificationOptions } from './notifications';

/** The real sweep, captured so the mock can be re-armed after `restoreAllMocks`. */
const recurrence = vi.hoisted(() => ({ expand: undefined as unknown }));

vi.mock('@/domain/recurrence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domain/recurrence')>();
  recurrence.expand = actual.expandOccurrences;
  return { ...actual, expandOccurrences: vi.fn(actual.expandOccurrences) };
});

const expandSpy = vi.mocked(expandOccurrences);

const ITEM_ID = 'item-1';
const DEDUPE_KEY = '2024-06-10::r1';
const OCC_KEY = '2024-06-10';

type CapturedToast = Omit<Toast, 'id' | 'duration'> & { duration?: number };
const toasts: CapturedToast[] = [];
const record = (toast: CapturedToast) => toasts.push(toast);

function item(id: string, kind: Item['kind'] = 'task'): Item {
  return normalizeItem({ ...createItem({ kind, title: `Item ${id}`, start: '2024-06-10' }), id });
}

beforeEach(async () => {
  await db.reminderLog.clear();
  await db.reminderFailures.clear();
  toasts.length = 0;
  vi.restoreAllMocks();
  expandSpy.mockReset();
  expandSpy.mockImplementation(recurrence.expand as typeof expandOccurrences);
});

afterAll(async () => {
  await db.delete();
});

describe('deliver', () => {
  it('records the reminder when the notification was shown', async () => {
    const delivered = await deliver(
      'Standup',
      '09:00 · 2024-06-10',
      ITEM_ID,
      DEDUPE_KEY,
      OCC_KEY,
      'info',
      {
        show: async () => true,
        pushToast: record,
        isVisible: () => false,
        notifyEnabled: true,
      },
    );

    expect(delivered).toBe(true);
    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(true);
    expect(toasts).toEqual([]);
  });

  it('records the reminder when only a visible toast was shown', async () => {
    const delivered = await deliver(
      'Standup',
      '09:00 · 2024-06-10',
      ITEM_ID,
      DEDUPE_KEY,
      OCC_KEY,
      'info',
      {
        show: async () => false,
        pushToast: record,
        isVisible: () => true,
        notifyEnabled: true,
      },
    );

    expect(delivered).toBe(true);
    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(true);
    expect(toasts).toEqual([
      { message: 'Standup — 09:00 · 2024-06-10', tone: 'info', duration: 8000 },
    ]);
  });

  it('does not record when the notification failed and the document is hidden', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    const delivered = await deliver(
      'Standup',
      '09:00 · 2024-06-10',
      ITEM_ID,
      DEDUPE_KEY,
      OCC_KEY,
      'info',
      {
        show: async () => false,
        pushToast: record,
        notifyEnabled: true,
      },
    );

    expect(delivered).toBe(false);
    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(false);
    expect(toasts).toEqual([]);
    expect(await undeliveredCount()).toBe(1);
    expect(await reminderFailureRepo.all()).toEqual([
      expect.objectContaining({
        itemId: ITEM_ID,
        dedupeKey: DEDUPE_KEY,
        occKey: OCC_KEY,
        title: 'Standup',
      }),
    ]);
  });

  it('appends one failure row across repeated undeliverable ticks and clears it on delivery', async () => {
    const show = vi.fn(async () => false);
    let hidden = true;
    const options = {
      show,
      pushToast: record,
      isVisible: () => !hidden,
      notifyEnabled: true,
    };

    for (let tick = 0; tick < 500; tick += 1) {
      await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', options);
    }
    // 500 undeliverable ticks must not append 500 rows for the same reminder.
    expect(await reminderFailureRepo.all()).toHaveLength(1);
    expect(await undeliveredCount()).toBe(1);

    hidden = false;
    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', options);

    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(true);
    expect(toasts).toHaveLength(1);
    expect(await undeliveredCount()).toBe(0);
  });

  it('retries an undelivered reminder on the next tick instead of deduping it', async () => {
    const show = vi.fn(async () => false);
    let hidden = true;
    const options = {
      show,
      pushToast: record,
      isVisible: () => !hidden,
      notifyEnabled: true,
    };

    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', options);
    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', options);
    expect(show).toHaveBeenCalledTimes(2);
    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(false);

    hidden = false;
    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', options);

    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(true);
    expect(toasts).toHaveLength(1);
    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', options);
    expect(show).toHaveBeenCalledTimes(3);
    expect(toasts).toHaveLength(1);
  });

  it('skips a reminder that was already recorded', async () => {
    await reminderLogRepo.record(ITEM_ID, DEDUPE_KEY);
    const show = vi.fn(async () => true);

    const delivered = await deliver(
      'Standup',
      '09:00 · 2024-06-10',
      ITEM_ID,
      DEDUPE_KEY,
      OCC_KEY,
      'info',
      {
        show,
        pushToast: record,
        notifyEnabled: true,
      },
    );

    expect(delivered).toBe(false);
    expect(show).not.toHaveBeenCalled();
    expect(toasts).toEqual([]);
  });

  it('passes the item/occurrence payload to the notification', async () => {
    const show = vi.fn(async () => true);

    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', {
      show,
      pushToast: record,
      notifyEnabled: true,
    });

    expect(show).toHaveBeenCalledWith('Standup', {
      body: '09:00 · 2024-06-10',
      tag: `${ITEM_ID}:${DEDUPE_KEY}`,
      actions: [
        { action: 'done', title: 'Done' },
        { action: 'snooze-10', title: 'Snooze 10m' },
        { action: 'snooze-60', title: 'Snooze 1h' },
      ],
      data: { itemId: ITEM_ID, occKey: OCC_KEY },
      requireInteraction: true,
    });
  });
});

describe('deliverDigest', () => {
  const today = new Date('2024-06-10T08:00:00');
  const todayKey = '2024-06-10';

  it('records the digest only when it was delivered', async () => {
    const shown = await deliverDigest([item('a'), item('b', 'habit')], today, {
      show: async () => true,
      pushToast: record,
      isVisible: () => false,
      notifyEnabled: true,
    });

    expect(shown).toBe(true);
    expect(await reminderLogRepo.wasFired(DIGEST_TAG, todayKey)).toBe(true);
    expect(toasts).toEqual([]);
  });

  it('does not record the digest when the notification failed and the document is hidden', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    const shown = await deliverDigest([item('a')], today, {
      show: async () => false,
      pushToast: record,
      notifyEnabled: true,
    });

    expect(shown).toBe(false);
    expect(await reminderLogRepo.wasFired(DIGEST_TAG, todayKey)).toBe(false);
    expect(toasts).toEqual([]);
  });

  it('retries an undelivered digest, reusing its build instead of re-sweeping', async () => {
    const show = vi.fn(async () => false);
    let hidden = true;
    const options = { show, pushToast: record, isVisible: () => !hidden, notifyEnabled: true };
    const items = [item('a')];

    await deliverDigest(items, today, options);
    const sweepsAfterFirst = expandSpy.mock.calls.length;
    expect(sweepsAfterFirst).toBeGreaterThan(0);

    await deliverDigest(items, today, options);
    // The tick that cannot deliver must not re-expand every item.
    expect(expandSpy.mock.calls.length).toBe(sweepsAfterFirst);
    expect(await reminderLogRepo.wasFired(DIGEST_TAG, todayKey)).toBe(false);
    // The digest is not a timed reminder, so it never inflates the failure count.
    expect(await undeliveredCount()).toBe(0);

    hidden = false;
    await deliverDigest(items, today, options);

    expect(await reminderLogRepo.wasFired(DIGEST_TAG, todayKey)).toBe(true);
    expect(toasts).toEqual([
      {
        message:
          'Daily digest — 1 pending today · 0 overdue · 0 bills due in next 7 days · 0 habits left today',
        tone: 'info',
        duration: 10000,
      },
    ]);

    await deliverDigest(items, today, options);
    expect(show).toHaveBeenCalledTimes(3);
    expect(toasts).toHaveLength(1);
  });

  it('counts mixed statuses by occurrence, bills per currency, habits left, and routes to Today', async () => {
    const at = (id: string, kind: Item['kind'], start: string, patch: object = {}): Item =>
      normalizeItem({ ...createItem({ kind, start }), id, ...patch } as Partial<Item>);
    const weekly = (id: string, status: Item['status'], occ: Record<string, string>) =>
      at(id, 'task', '2024-06-03', {
        status,
        recurrence: {
          freq: 'weekly',
          interval: 1,
          weekStartsOn: 1,
          byWeekday: [1],
          exceptions: [],
          overrides: {},
        },
        occurrences: Object.fromEntries(
          Object.entries(occ).map(([k, status]) => [k, { status, completedAt: null }]),
        ),
      });
    const bill = (id: string, start: string, amount: number, currency: string, patch = {}) =>
      at(id, 'bill', start, { data: { amount, currency, payments: {} }, ...patch });
    const items = [
      at('pending', 'task', '2024-06-10'),
      at('done', 'task', '2024-06-10', { status: 'done' }),
      at('cancelled', 'task', '2024-06-10', { status: 'cancelled' }),
      // Item done, but today's occurrence is todo: counts pending, not overdue.
      weekly('occ-todo', 'done', { '2024-06-03': 'done', '2024-06-10': 'todo' }),
      // Item todo, but today's occurrence is done and last week's cancelled.
      weekly('occ-done', 'todo', { '2024-06-03': 'cancelled', '2024-06-10': 'done' }),
      at('overdue', 'task', '2024-06-09'),
      at('overdue-cancelled', 'task', '2024-06-08', { status: 'cancelled' }),
      at('overdue-done', 'task', '2024-06-08', { status: 'done' }),
      at('habit-left', 'habit', '2024-06-10'),
      at('habit-done', 'habit', '2024-06-10', {
        occurrences: { '2024-06-10': { status: 'done', completedAt: null } },
      }),
      at('habit-cancelled', 'habit', '2024-06-10', {
        occurrences: { '2024-06-10': { status: 'cancelled', completedAt: null } },
      }),
      at('habit-not-today', 'habit', '2024-06-11'),
      bill('bill-a', '2024-06-10', 10, 'USD'),
      bill('bill-b', '2024-06-10', 15, 'USD'),
      bill('bill-c', '2024-06-13', 5, 'EUR'),
      bill('bill-paid', '2024-06-10', 99, 'USD', {
        data: {
          amount: 99,
          currency: 'USD',
          payments: { '2024-06-10': { paidAt: 1, amount: 99 } },
        },
      }),
      bill('bill-cancelled', '2024-06-12', 7, 'EUR', { status: 'cancelled' }),
      bill('bill-done', '2024-06-10', 77, 'USD', { status: 'done' }),
      bill('bill-far', '2024-06-20', 1000, 'USD'),
    ];
    let shownOptions: AppNotificationOptions | undefined;
    await deliverDigest(items, today, {
      show: async (_title, options) => {
        shownOptions = options;
        return true;
      },
      pushToast: record,
      isVisible: () => false,
      notifyEnabled: true,
    });

    expect(shownOptions?.body).toBe(
      '2 pending today · 1 overdue · 3 bills due in next 7 days (2 today, EUR 5, USD 25) · 1 habits left today',
    );
    expect(shownOptions?.data).toEqual({ itemId: '', occKey: todayKey, route: '/today' });
    expect(toasts).toEqual([]);
  });
});

describe('notificationsEnabled gate', () => {
  it('shows no device notification while the setting is off but still toasts and records', async () => {
    const show = vi.fn(async () => true);

    const delivered = await deliver(
      'Standup',
      '09:00 · 2024-06-10',
      ITEM_ID,
      DEDUPE_KEY,
      OCC_KEY,
      'info',
      {
        show,
        pushToast: record,
        isVisible: () => true,
        notifyEnabled: false,
      },
    );

    expect(show).not.toHaveBeenCalled();
    expect(delivered).toBe(true);
    expect(toasts).toEqual([
      { message: 'Standup — 09:00 · 2024-06-10', tone: 'info', duration: 8000 },
    ]);
    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(true);
  });

  it('treats a caller that passes no gate as notifications off', async () => {
    const show = vi.fn(async () => true);

    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', {
      show,
      pushToast: record,
      isVisible: () => true,
    });

    expect(show).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
  });

  it('leaves a gated reminder undelivered while hidden, then delivers it once enabled', async () => {
    const show = vi.fn(async () => true);

    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', {
      show,
      pushToast: record,
      isVisible: () => false,
      notifyEnabled: false,
    });
    expect(show).not.toHaveBeenCalled();
    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(false);

    const delivered = await deliver(
      'Standup',
      '09:00 · 2024-06-10',
      ITEM_ID,
      DEDUPE_KEY,
      OCC_KEY,
      'info',
      {
        show,
        pushToast: record,
        isVisible: () => false,
        notifyEnabled: true,
      },
    );

    expect(delivered).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(true);
  });

  it('shows the digest as a toast only while device notifications are off', async () => {
    const show = vi.fn(async () => true);
    const today = new Date('2024-06-10T08:00:00');

    const shown = await deliverDigest([item('a')], today, {
      show,
      pushToast: record,
      isVisible: () => true,
      notifyEnabled: false,
    });

    expect(show).not.toHaveBeenCalled();
    expect(shown).toBe(true);
    expect(toasts).toEqual([
      {
        message:
          'Daily digest — 1 pending today · 0 overdue · 0 bills due in next 7 days · 0 habits left today',
        tone: 'info',
        duration: 10000,
      },
    ]);
  });
});

describe('notification preview masking', () => {
  it('masks title/body per level', () => {
    expect(maskNotification('Standup', '09:00 · 2024-06-10', 'full')).toEqual({
      title: 'Standup',
      body: '09:00 · 2024-06-10',
    });
    expect(maskNotification('Standup', '09:00 · 2024-06-10', 'title')).toEqual({
      title: 'Standup',
      body: undefined,
    });
    expect(maskNotification('Standup', '09:00 · 2024-06-10', 'generic')).toEqual({
      title: 'EisenMatrix Calendar',
      body: 'Reminder',
    });
  });

  it('masks only the device card; the toast stays full and records', async () => {
    let shownTitle = '';
    let body: string | undefined = 'unset';
    const capture = async (title: string, options: AppNotificationOptions) => {
      shownTitle = title;
      body = options.body;
      return true;
    };
    const base = { pushToast: record, notifyEnabled: true, preview: 'generic' as const };
    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', {
      ...base,
      show: capture,
    });
    expect(shownTitle).toBe('EisenMatrix Calendar');
    expect(body).toBe('Reminder');
    expect(toasts).toEqual([]);
    expect(await reminderLogRepo.wasFired(ITEM_ID, DEDUPE_KEY)).toBe(true);
    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, `${DEDUPE_KEY}::g`, OCC_KEY, 'info', {
      ...base,
      show: async () => false,
      isVisible: () => true,
    });
    expect(toasts[0].message).toBe('Standup — 09:00 · 2024-06-10');
  });

  it('digitises the digest body under Generic', async () => {
    let body: string | undefined;
    const day = new Date('2024-06-10T08:00:00');
    await deliverDigest([item('a')], day, {
      show: async (_title, options) => {
        body = options.body;
        return true;
      },
      pushToast: record,
      isVisible: () => false,
      notifyEnabled: true,
      preview: 'generic',
    });
    expect(body).toContain('items today');
  });
});

describe('reminder toast actions', () => {
  const handlers = () => ({
    snooze: vi.fn(async () => {}),
    done: vi.fn(async () => {}),
    open: vi.fn(async () => {}),
  });
  const opts = (reminderActions: ReturnType<typeof handlers>) => ({
    show: async () => false,
    pushToast: record,
    isVisible: () => true,
    notifyEnabled: false,
    reminderActions,
  });

  it('attaches labelled actions wired to the occurrence, logged once; snooze re-fires', async () => {
    const h = handlers();
    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', opts(h));

    expect(toasts).toHaveLength(1);
    const actions = toasts[0].actions!;
    expect(actions.map((a) => a.label)).toEqual(['Snooze 10m', 'Snooze 1h', 'Done', 'Open']);
    for (const action of actions) await action.onAction();
    expect(h.snooze).toHaveBeenCalledWith(ITEM_ID, OCC_KEY, 10);
    expect(h.snooze).toHaveBeenCalledWith(ITEM_ID, OCC_KEY, 60);
    expect(h.done).toHaveBeenCalledWith(ITEM_ID, OCC_KEY);
    expect(h.open).toHaveBeenCalledWith(ITEM_ID, OCC_KEY);
    // Acting on the toast never records delivery again.
    expect(await db.reminderLog.count()).toBe(1);

    // The snooze row gets a fresh reminder id, hence a fresh dedupe key that re-fires.
    await deliver(
      'Standup',
      '09:10 · 2024-06-10',
      ITEM_ID,
      `${OCC_KEY}::snooze-1`,
      OCC_KEY,
      'info',
      opts(h),
    );
    expect(toasts).toHaveLength(2);
    await deliver('Standup', '09:00 · 2024-06-10', ITEM_ID, DEDUPE_KEY, OCC_KEY, 'info', opts(h));
    expect(toasts).toHaveLength(2);
    expect(await db.reminderLog.count()).toBe(2);
  });
});
