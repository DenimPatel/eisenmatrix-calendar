import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { reminderFailureRepo } from '@/db/repository';
import { patchItem, toggleDone } from '@/domain/itemActions';
import { upcomingReminders, withSnooze, type ScheduledReminder } from '@/domain/reminders';
import { useItems, useSetting } from '@/hooks/useData';
import { newId } from '@/lib/id';
import { formatDisplayDate, formatISODate } from '@/lib/date';
import { useUiStore } from '@/store/useUiStore';
import { DEFAULT_SETTINGS, type AppSettings, type Item } from '@/types';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { deliver } from '@/pwa/delivery';
import { notificationPermission, showAppNotification } from '@/pwa/notifications';

const rowCls =
  'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-elevated px-3 py-2';
const act = (label: string, fn: () => void, variant: 'outline' | 'ghost' = 'outline') => (
  <Button key={label} variant={variant} size="sm" onClick={fn}>
    {label}
  </Button>
);
const time = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Snooze like ReminderRuntime's notification action: one absolute 10m reminder via patchItem. */
function snooze(item: Item, after?: () => Promise<unknown>): void {
  const reminder = { id: newId(), absolute: Date.now() + 600_000, label: 'Snoozed 10m' };
  void patchItem(
    item.id,
    { reminders: withSnooze(item.reminders, reminder) },
    { silent: true },
  ).then(after);
}

export function RemindersCentre() {
  const items = useItems();
  const settings = useSetting<AppSettings>('app', DEFAULT_SETTINGS);
  const failures = useLiveQuery(() => reminderFailureRepo.all(), [], []);
  const openEditor = useUiStore((s) => s.openEditor);
  const pushToast = useUiStore((s) => s.pushToast);
  const [testResult, setTestResult] = useState<string | null>(null);
  const nowMs = new Date().getTime();
  const groups = new Map<string, ScheduledReminder[]>();
  for (const row of upcomingReminders(items, new Date(nowMs), new Date(nowMs + 7 * 86_400_000))) {
    const key = formatISODate(new Date(row.fireAt));
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const byId = new Map(items.map((item) => [item.id, item]));
  const sendTest = async () => {
    const perm = notificationPermission();
    let channel: 'device' | 'toast' | null = null;
    const delivered = await deliver(
      'Test reminder',
      'This is a test reminder.',
      '__test__',
      `test-${Date.now()}`,
      formatISODate(new Date()),
      'info',
      {
        notifyEnabled: settings.notificationsEnabled,
        recordFailure: false,
        show: async (title, options) => {
          const shown = await showAppNotification(title, options);
          if (shown) channel = 'device';
          return shown;
        },
        pushToast: (toast) => {
          channel = 'toast';
          pushToast(toast);
        },
      },
    );
    setTestResult(
      !delivered
        ? `Test reminder blocked — could not be shown (permission: ${perm}).`
        : channel === 'device'
          ? 'Test reminder shown on this device.'
          : settings.notificationsEnabled && perm !== 'granted'
            ? `Test blocked on device (permission: ${perm}) — shown as in-app toast only.`
            : 'Test reminder shown as in-app toast only.',
    );
  };
  return (
    <section className="card space-y-3 p-4" aria-label="Reminders centre">
      <h2 className="text-sm font-semibold text-fg">Reminders</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => void sendTest()}>
          Send test reminder
        </Button>
        {testResult && (
          <p className="text-xs text-muted" role="status">
            {testResult}
          </p>
        )}
      </div>
      <h3 className="text-xs font-semibold text-fg">Upcoming reminders</h3>
      {groups.size === 0 ? (
        <EmptyState title="No upcoming reminders" className="p-4" />
      ) : (
        [...groups.entries()].map(([day, rows]) => (
          <div key={day}>
            <p className="mb-1 text-xs font-medium text-muted">
              {formatDisplayDate(new Date(rows[0].fireAt))}
            </p>
            <ul className="space-y-2">
              {rows.map((row) => (
                <li
                  key={`${row.item.id}:${row.occKey}:${row.reminder.id}:${row.fireAt}`}
                  className={rowCls}
                >
                  <span className="text-sm text-fg">
                    {row.occurrence.title || row.item.title}
                    <span className="ml-2 text-xs text-muted">{time(row.fireAt)}</span>
                  </span>
                  <span className="flex gap-2">
                    {act('Open', () => openEditor(row.item, row.occKey))}
                    {act('Snooze', () => snooze(row.item))}
                    {act('Done', () => void toggleDone(row.item, row.occKey), 'ghost')}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
      <h3 className="text-xs font-semibold text-fg">Missed reminders</h3>
      {failures.length === 0 ? (
        <EmptyState title="No missed reminders" className="p-4" />
      ) : (
        <ul className="space-y-2">
          {failures.map((failure) => {
            const item = byId.get(failure.itemId);
            const clear = () => reminderFailureRepo.clear(failure.itemId, failure.dedupeKey);
            return (
              <li key={`${failure.itemId}:${failure.dedupeKey}`} className={rowCls}>
                <span className="text-sm text-fg">
                  {item?.title ?? failure.title}
                  <span className="ml-2 text-xs text-muted">{failure.occKey}</span>
                </span>
                <span className="flex gap-2">
                  {item && act('Open', () => openEditor(item, failure.occKey))}
                  {item && act('Snooze', () => snooze(item, clear))}
                  {act('Dismiss', () => void clear(), 'ghost')}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
