import { describe, expect, it, vi } from 'vitest';
import { itemRepo } from '@/db/repository';
import { createItem, normalizeItem } from '@/domain/itemFactory';
import { completeOccurrencePatch, isOccKey } from '@/domain/completeOccurrence';
import { formatISODate } from '@/lib/date';
import {
  clickUrl,
  completeFromNotification,
  handleNotificationClick,
  type ClientsLike,
  type NotificationLike,
  type WindowClientLike,
} from './notificationClick';

function fakeClient(): {
  client: WindowClientLike;
  focus: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
} {
  const focus = vi.fn(async () => undefined);
  const postMessage = vi.fn();
  return { client: { focus, postMessage }, focus, postMessage };
}

function fakeClients(windowClients: WindowClientLike[]): {
  clients: ClientsLike;
  matchAll: ReturnType<typeof vi.fn>;
  openWindow: ReturnType<typeof vi.fn>;
} {
  const matchAll = vi.fn(async () => windowClients);
  const openWindow = vi.fn(async () => null);
  return { clients: { matchAll, openWindow }, matchAll, openWindow };
}

function fakeNotification(data?: unknown): {
  notification: NotificationLike;
  close: ReturnType<typeof vi.fn>;
} {
  const close = vi.fn();
  return { notification: { data, close }, close };
}

describe('handleNotificationClick', () => {
  const seed = (id: string, occKey: string) =>
    itemRepo.create({ ...createItem({ kind: 'task', title: id, start: occKey }), id });

  it('closes the notification and focuses the first window client with an OPEN_ITEM message', async () => {
    const { client, focus, postMessage } = fakeClient();
    const { clients, matchAll, openWindow } = fakeClients([client]);
    const { notification, close } = fakeNotification({ itemId: 'item-1', occKey: '2026-01-05' });

    await handleNotificationClick(clients, notification, 'done');

    expect(close).toHaveBeenCalledTimes(1);
    expect(matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: 'OPEN_ITEM',
      itemId: 'item-1',
      occKey: '2026-01-05',
      action: 'done',
    });
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('opens a new window carrying the payload when no client is open (#86)', async () => {
    const occKey = formatISODate(new Date());
    await seed('sw-done', occKey);
    const { clients, openWindow } = fakeClients([]);
    const { notification, close } = fakeNotification({ itemId: 'sw-done', occKey });

    await handleNotificationClick(clients, notification, 'done');
    expect(close).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledWith('./');
    expect((await itemRepo.get('sw-done'))!.occurrences[occKey]?.status).toBe('done');
    expect(await completeFromNotification('sw-done', occKey, 2000)).toBe(false);
  });

  it('carries itemId/occKey/action into openWindow when the SW write cannot land (#86)', async () => {
    const { clients, openWindow } = fakeClients([]);
    const { notification, close } = fakeNotification({
      itemId: 'missing-item',
      occKey: '2026-02-01',
    });
    await handleNotificationClick(clients, notification, 'done');
    expect(openWindow).toHaveBeenCalledWith('./?itemId=missing-item&occKey=2026-02-01&action=done');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('drops an invalid occKey from the carried URL', async () => {
    expect(clickUrl({ itemId: 'x', occKey: 'not-a-date' }, 'done')).toBe('./?itemId=x&action=done');
    expect(clickUrl({ itemId: 'x', occKey: '2026-13-40' }, 'done')).toBe('./?itemId=x&action=done');
  });

  it('completeFromNotification completes once: second Done shifts nothing', async () => {
    const occKey = formatISODate(new Date());
    await seed('twice', occKey);
    expect(await completeFromNotification('twice', occKey, 1000)).toBe(true);
    const first = (await itemRepo.get('twice'))!.occurrences[occKey];
    expect(first).toMatchObject({ status: 'done', completedAt: 1000 });
    expect(await completeFromNotification('twice', occKey, 2000)).toBe(false);
    expect((await itemRepo.get('twice'))!.occurrences[occKey]).toEqual(first);
  });

  it('carries undefined identity fields and action when the notification has no data', async () => {
    const { client, postMessage } = fakeClient();
    const { clients } = fakeClients([client]);
    const { notification } = fakeNotification(undefined);

    await handleNotificationClick(clients, notification, undefined);

    expect(postMessage).toHaveBeenCalledWith({
      type: 'OPEN_ITEM',
      itemId: undefined,
      occKey: undefined,
      action: undefined,
    });
  });

  it('carries a digest route to the window client instead of opening one', async () => {
    const { client, postMessage } = fakeClient();
    const { clients, openWindow } = fakeClients([client]);
    const { notification } = fakeNotification({
      itemId: '',
      occKey: '2024-06-10',
      route: '/today',
    });

    await handleNotificationClick(clients, notification, undefined);

    expect(postMessage).toHaveBeenCalledWith({
      type: 'OPEN_ITEM',
      itemId: '',
      occKey: '2024-06-10',
      action: undefined,
      route: '/today',
    });
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('opens the Today route directly when no window client is open', async () => {
    const { clients, openWindow } = fakeClients([]);
    const { notification } = fakeNotification({
      itemId: '',
      occKey: '2024-06-10',
      route: '/today',
    });

    await handleNotificationClick(clients, notification, undefined);

    expect(openWindow).toHaveBeenCalledWith('./#/today');
  });

  it('uses only the first client when several windows are open', async () => {
    const first = fakeClient();
    const second = fakeClient();
    const { clients } = fakeClients([first.client, second.client]);

    await handleNotificationClick(
      clients,
      fakeNotification({ itemId: 'a' }).notification,
      'snooze-10',
    );

    expect(first.postMessage).toHaveBeenCalledTimes(1);
    expect(second.focus).not.toHaveBeenCalled();
    expect(second.postMessage).not.toHaveBeenCalled();
  });
});

describe('completeOccurrencePatch (#86 pure helper)', () => {
  const OCC = '2026-07-20';
  const weekly = (kind: 'task' | 'bill') => {
    const item = normalizeItem({
      id: `${kind}-1`,
      kind,
      recurrence: { freq: 'weekly', interval: 1, weekStartsOn: 1, exceptions: [], overrides: {} },
      start: OCC,
      title: 'T',
      ...(kind === 'bill' ? { data: { amount: 100, currency: 'USD', payee: 'Landlord' } } : {}),
    } as never);
    return item;
  };

  it('completes once, then is a no-op; cancelled untouched; invalid keys rejected', () => {
    const item = weekly('task');
    expect(completeOccurrencePatch(item, OCC, 1000)?.occurrences?.[OCC]).toMatchObject({
      status: 'done',
      completedAt: 1000,
    });
    const state = (status: 'done' | 'cancelled', completedAt: number | null) => ({
      ...item,
      occurrences: { [OCC]: { status, completedAt } },
    });
    expect(completeOccurrencePatch(state('done', 1000), OCC, 2000)).toBeNull();
    expect(completeOccurrencePatch(state('cancelled', null), OCC, 1000)).toBeNull();
    expect(completeOccurrencePatch(item, 'not-a-date', 1000)).toBeNull();
    expect(isOccKey('2026-13-40')).toBe(false);
    expect(isOccKey(OCC)).toBe(true);
  });

  it('bills record the full expected payment and no-op once paid', () => {
    const patch = completeOccurrencePatch(weekly('bill'), OCC, 1000);
    expect(patch?.data).toMatchObject({
      amount: 100,
      payments: { [OCC]: { paidAt: 1000, amount: 100 } },
    });
    const paid = weekly('bill');
    paid.occurrences = { [OCC]: { status: 'done', completedAt: 1000 } };
    paid.data = { ...paid.data, payments: { [OCC]: { paidAt: 1000, amount: 100 } } };
    expect(completeOccurrencePatch(paid, OCC, 2000)).toBeNull();
  });
});
