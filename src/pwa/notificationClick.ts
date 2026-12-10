import { itemRepo } from '@/db/repository';
import { completeOccurrencePatch, isOccKey } from '@/domain/completeOccurrence';

export interface NotificationClickData {
  itemId?: string;
  occKey?: string;
  route?: string;
}

export interface NotificationClickPayload {
  type: 'OPEN_ITEM';
  itemId?: string;
  occKey?: string;
  action?: string;
  route?: string;
}

export interface NotificationLike {
  data?: unknown;
  close(): void;
}

export interface WindowClientLike {
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
}

export interface ClientsLike {
  matchAll(options: {
    type: 'window';
    includeUncontrolled: boolean;
  }): Promise<readonly WindowClientLike[]>;
  openWindow(url: string): Promise<unknown>;
}

export async function completeFromNotification(
  itemId: string | undefined,
  occKey: string | undefined,
  ts?: number,
) {
  if (!itemId || !isOccKey(occKey)) return false;
  try {
    const result = await itemRepo.updateAtomic(itemId, (stored) => {
      const patch = completeOccurrencePatch(stored, occKey, ts);
      return patch ? { ...patch, history: stored.history.slice(-50) } : null;
    });
    return result !== undefined;
  } catch {
    return false;
  }
}

/** No-client URL carrying the click payload (#86); invalid occKeys dropped. */
export function clickUrl(data: NotificationClickData, action: string | undefined): string {
  const params = new URLSearchParams();
  if (data.itemId) params.set('itemId', data.itemId);
  if (data.itemId && isOccKey(data.occKey)) params.set('occKey', data.occKey);
  if (action) params.set('action', action);
  const query = params.toString();
  if (!query) return data.route === '/today' ? './#/today' : './';
  return data.route === '/today' ? `./#/today?${query}` : `./?${query}`;
}
export async function handleNotificationClick(
  clients: ClientsLike,
  notification: NotificationLike,
  action: string | undefined,
): Promise<void> {
  const data = (notification.data ?? {}) as NotificationClickData;
  notification.close();

  const doneWritten =
    action === 'done' ? await completeFromNotification(data.itemId, data.occKey) : false;

  const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  const payload: NotificationClickPayload = {
    type: 'OPEN_ITEM',
    itemId: data.itemId,
    occKey: data.occKey,
    action,
    route: data.route,
  };
  if (windowClients.length > 0) {
    const client = windowClients[0];
    await client.focus();
    client.postMessage(payload);
  } else if (doneWritten) {
    await clients.openWindow(data.route === '/today' ? './#/today' : './');
  } else {
    await clients.openWindow(clickUrl(data, action));
  }
}
