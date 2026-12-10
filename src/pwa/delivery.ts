import { reminderFailureRepo, reminderLogRepo } from '@/db/repository';
import { expandOccurrences } from '@/domain/recurrence';
import { addDays, endOfDay, formatISODate, startOfDay } from '@/lib/date';
import { useUiStore, type Toast } from '@/store/useUiStore';
import type { BillItem, Item, Occurrence } from '@/types';
import { showAppNotification, type AppNotificationOptions } from './notifications';

export const DIGEST_TAG = '__digest__';
export const LOOKBACK_MS = 24 * 60 * 60 * 1000;
const APP_NAME = 'EisenMatrix Calendar';

/** Card copy for a device notification under a preview level; toasts stay full. */
export function maskNotification(
  title: string,
  body: string | undefined,
  preview: 'full' | 'title' | 'generic' = 'full',
): { title: string; body?: string } {
  if (preview === 'generic') return { title: APP_NAME, body: 'Reminder' };
  return { title, body: preview === 'title' ? undefined : body };
}

type PushToast = (toast: Omit<Toast, 'id' | 'duration'> & { duration?: number }) => void;

/** Reminder-toast item actions, injected by ReminderRuntime (no delivery→itemActions import). */
export interface ReminderToastHandlers {
  snooze: (itemId: string, occKey: string, minutes: number) => void | Promise<void>;
  done: (itemId: string, occKey: string) => void | Promise<void>;
  open: (itemId: string, occKey: string) => void | Promise<void>;
}

export interface DeliverOptions {
  toastDuration?: number;
  /** Prefix of the fallback toast; defaults to the notification title. */
  toastTitle?: string;
  /** Replaces the default reminder notification payload (used by the digest). */
  notification?: AppNotificationOptions;
  /**
   * Mirrors the `notificationsEnabled` setting. Device notifications are opt-in,
   * so it defaults to off and a caller that forgets cannot show one; the in-app
   * toast fallback is never gated by it.
   */
  notifyEnabled?: boolean;
  /** Lock-screen preview detail; masks only `show`, never the toast. */
  preview?: 'full' | 'title' | 'generic';
  /**
   * Whether an undeliverable attempt is persisted as a failure row. On for reminders (so the
   * loss is discoverable); off for the digest, which is not a timed reminder and would otherwise
   * inflate the "undelivered reminders" count.
   */
  recordFailure?: boolean;
  reminderActions?: ReminderToastHandlers;
  /** Test seams; production uses the real notification API, store and document. */
  show?: (title: string, options: AppNotificationOptions) => Promise<boolean>;
  pushToast?: PushToast;
  isVisible?: () => boolean;
}

function documentIsVisible(): boolean {
  return typeof document !== 'undefined' && !document.hidden;
}

/**
 * Show one reminder and record it as fired only when it was actually delivered:
 * either the notification was shown, or the in-app toast appeared while the
 * document was visible. An undelivered reminder is left unfired so the next tick
 * (and, ultimately, the `visibilitychange` tick) retries it instead of letting
 * the dedupe window suppress it forever. Retries are bounded by the caller's
 * existing `LOOKBACK_MS` window and happen at most once per tick.
 *
 * `notifyEnabled === false` (the `notificationsEnabled` setting) skips the device
 * notification and falls through to the toast, which is why it does not count as
 * a failure: reminders still reach the user while the app is open.
 *
 * An attempt that reaches neither the user nor a visible toast is persisted as a
 * `reminderFailureRepo` row (never the `reminderLog` key) so it stays discoverable
 * once it ages out of the lookback, and a successful delivery clears any such row.
 */
export async function deliver(
  title: string,
  body: string,
  itemId: string,
  dedupeKey: string,
  occurrenceKey: string,
  tone: Toast['tone'] = 'info',
  options: DeliverOptions = {},
): Promise<boolean> {
  const {
    toastDuration = 8000,
    toastTitle = title,
    notification = {
      body,
      tag: `${itemId}:${dedupeKey}`,
      actions: [
        { action: 'done', title: 'Done' },
        { action: 'snooze-10', title: 'Snooze 10m' },
        { action: 'snooze-60', title: 'Snooze 1h' },
      ],
      data: { itemId, occKey: occurrenceKey },
      requireInteraction: true,
    },
    show = showAppNotification,
    pushToast = (toast) => void useUiStore.getState().pushToast(toast),
    isVisible = documentIsVisible,
    notifyEnabled = false,
    preview = 'full',
    recordFailure = true,
    reminderActions,
  } = options;

  // Dedupe per reminder (not per occurrence) so an item with several reminders
  // fires each of them, and snoozes can re-fire under a fresh key.
  if (await reminderLogRepo.wasFired(itemId, dedupeKey)) return false;

  // A caller-supplied payload (the digest) is already pre-masked: generic keeps its
  // counts body instead of forcing the reminder's `Reminder` placeholder.
  const shown =
    preview === 'generic' && options.notification
      ? { title: APP_NAME, body: notification.body }
      : maskNotification(title, notification.body, preview);
  if (notifyEnabled && (await show(shown.title, { ...notification, body: shown.body }))) {
    await reminderLogRepo.record(itemId, dedupeKey);
    await reminderFailureRepo.clear(itemId, dedupeKey);
    return true;
  }

  // A toast nobody can see is not delivery, so it is not queued while hidden:
  // that is what keeps repeated retries from stacking duplicate, already stale
  // toasts for when the tab regains focus.
  if (!isVisible()) {
    if (recordFailure) {
      await reminderFailureRepo.record({ itemId, dedupeKey, occKey: occurrenceKey, title });
    }
    return false;
  }

  // The toast is the delivery record point (logged below); acting never records again.
  // The digest has no occurrence to act on. A snooze's fresh reminder id gives a fresh
  // dedupe key, so its re-fire is not deduped out by this record.
  const actions =
    reminderActions && itemId !== DIGEST_TAG
      ? [
          {
            label: 'Snooze 10m',
            onAction: () => reminderActions.snooze(itemId, occurrenceKey, 10),
          },
          {
            label: 'Snooze 1h',
            onAction: () => reminderActions.snooze(itemId, occurrenceKey, 60),
          },
          { label: 'Done', onAction: () => reminderActions.done(itemId, occurrenceKey) },
          { label: 'Open', onAction: () => reminderActions.open(itemId, occurrenceKey) },
        ]
      : undefined;
  pushToast({
    message: `${toastTitle} — ${body}`,
    tone,
    duration: toastDuration,
    ...(actions ? { actions } : {}),
  });
  await reminderLogRepo.record(itemId, dedupeKey);
  await reminderFailureRepo.clear(itemId, dedupeKey);
  return true;
}

/** Reminders whose last delivery attempt failed and has not yet succeeded. */
export async function undeliveredCount(): Promise<number> {
  return reminderFailureRepo.count();
}

/**
 * The last undelivered digest build, keyed by the `items` reference and day so a
 * tick that still cannot deliver reuses it instead of re-sweeping every item.
 */
let lastDigestBuild: { items: Item[]; dayKey: string; body: string } | null = null;

function isUnpaidBill(occ: Occurrence): occ is Occurrence & { item: BillItem } {
  return (
    occ.item.kind === 'bill' &&
    occ.status !== 'done' &&
    occ.status !== 'cancelled' &&
    !occ.item.data.payments?.[occ.occKey]
  );
}

/**
 * Digest body from occurrence status (as on Today), never `item.status`: pending
 * today excludes done/cancelled (bills and habits have their own segments),
 * overdue excludes done/cancelled habits, bills are unpaid occurrences due
 * today/within 7 days totalled per currency, habits are due-today remaining.
 */
export function buildDigestBody(items: Item[], now: Date): string {
  const visible = items.filter((item) => !item.archivedAt);
  const dayStart = startOfDay(now);
  const dayEnd = endOfDay(now);
  const expand = (from: Date, to: Date) =>
    visible.flatMap((item) => expandOccurrences(item, from, to));
  const todayOccs = expand(dayStart, dayEnd);
  const pendingToday = todayOccs.filter(
    (occ) =>
      occ.item.kind !== 'habit' &&
      occ.item.kind !== 'bill' &&
      occ.status !== 'done' &&
      occ.status !== 'cancelled',
  ).length;
  const overdue = expand(addDays(dayStart, -30), addDays(dayStart, -1)).filter(
    (occ) => occ.item.kind !== 'habit' && occ.status !== 'done' && occ.status !== 'cancelled',
  ).length;
  const billsToday = todayOccs.filter(isUnpaidBill);
  const billsWeek = expand(dayStart, addDays(dayEnd, 7)).filter(isUnpaidBill);
  const totals = new Map<string, number>();
  for (const occ of billsWeek) {
    const { currency, amount } = occ.item.data;
    totals.set(currency, Math.round(((totals.get(currency) ?? 0) + amount) * 100) / 100);
  }
  const totalText = [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, total]) => `${currency} ${total}`)
    .join(', ');
  const billsText = billsWeek.length
    ? `${billsWeek.length} bills due in next 7 days (${billsToday.length} today, ${totalText})`
    : '0 bills due in next 7 days';
  const habitsLeft = new Set(
    todayOccs
      .filter(
        (occ) => occ.item.kind === 'habit' && occ.status !== 'done' && occ.status !== 'cancelled',
      )
      .map((occ) => occ.item.id),
  ).size;
  return `${pendingToday} pending today · ${overdue} overdue · ${billsText} · ${habitsLeft} habits left today`;
}

/** Daily digest; same delivery rule as `deliver`, no per-occurrence actions. */
export async function deliverDigest(
  items: Item[],
  now: Date,
  options: DeliverOptions = {},
): Promise<boolean> {
  const todayKey = formatISODate(now);
  // Dedupe first so an undelivered digest that retries every tick does not also
  // re-expand every item twice per minute.
  if (await reminderLogRepo.wasFired(DIGEST_TAG, todayKey)) return false;

  // Reuse the previous attempt's build while it is still undelivered, so a tick
  // that cannot deliver skips both `expandOccurrences` sweeps entirely.
  const cached =
    lastDigestBuild && lastDigestBuild.items === items && lastDigestBuild.dayKey === todayKey
      ? lastDigestBuild
      : null;

  let body: string;
  if (options.preview === 'generic') {
    body = buildDigestBody(items, now).split(' · ')[0].replace('pending today', 'items today');
  } else if (cached) {
    body = cached.body;
  } else {
    body = buildDigestBody(items, now);
    lastDigestBuild = { items, dayKey: todayKey, body };
  }

  const delivered = await deliver(
    'Your day at a glance',
    body,
    DIGEST_TAG,
    todayKey,
    todayKey,
    'info',
    {
      toastDuration: 10000,
      toastTitle: 'Daily digest',
      notification: {
        body,
        tag: DIGEST_TAG,
        data: { itemId: '', occKey: todayKey, route: '/today' },
      },
      ...options,
      recordFailure: false,
    },
  );
  if (delivered) lastDigestBuild = null;
  return delivered;
}
