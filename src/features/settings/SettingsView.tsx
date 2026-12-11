import { useEffect, useRef, useState } from 'react';
import {
  Download,
  FileJson,
  FileSpreadsheet,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  CalendarClock,
} from 'lucide-react';
import { useItems, useLists, useSetting } from '@/hooks/useData';
import { useUiStore } from '@/store/useUiStore';
import { backupRepo, dataRepo, itemRepo, listRepo, resetRepo, settingsRepo } from '@/db/repository';
import { Button } from '@/components/ui/Button';
import { Dialog, ConfirmDialog } from '@/components/ui/Dialog';
import { Field, Select, Toggle } from '@/components/ui/Form';
import {
  BACKUP_VERSION,
  assertImportFileSize,
  buildBackup,
  backupToJSON,
  downloadFile,
  mergeImportedLists,
  parseBackup,
  planImport,
  pickFile,
  readTextFile,
  timestampedName,
  type ImportStrategy,
} from '@/lib/backup';
import { csvToItems, itemsToCSV } from '@/lib/csv';
import { itemsToICSWithSkipped } from '@/lib/ics';
import { normalizeItem } from '@/domain/itemFactory';
import { buildSampleItems, loadSampleData } from '@/lib/sampleData';
import {
  LEGACY_MIGRATION_KEY,
  LEGACY_MIGRATION_VERSION,
  runLegacyMigration,
} from '@/db/migrations/legacyTasks';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type Item,
  type List,
  type NotificationPreviewLevel,
  type TextSizePreference,
  type ThemePreference,
} from '@/types';
import { traceFailure } from '@/lib/failureTrace';
import { notifyQuotaExceeded, QUOTA_MESSAGE } from '@/lib/quota';
import {
  DEFAULT_STORAGE_PERSISTENCE_STATE,
  STORAGE_PERSISTENCE_KEY,
  type StoragePersistenceState,
} from '@/lib/storage';
import { cn } from '@/lib/cn';
import { RemindersCentre } from './RemindersCentre';
import { calendarDaysBetween } from '@/lib/date';
import { DEFAULT_VIEW_ITEMS, resolveDefaultView } from '@/features/shell/nav';

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object') {
    const { message } = error as { message?: unknown };
    if (typeof message === 'string' && message) return message;
  }
  return 'Unknown error';
}

type Snapshot = Awaited<ReturnType<typeof backupRepo.all>>[number];

interface PendingImport {
  kind: 'json' | 'csv';
  items: Item[];
  lists: List[];
  invalid: number;
  invalidLists: number;
  skippedBlank: number;
}

function snapshotMeta(row: Snapshot): string {
  let count = '?';
  try {
    const payload = JSON.parse(row.payload) as { items?: unknown; tasks?: unknown };
    const raw = Array.isArray(payload.items) ? payload.items : payload.tasks;
    if (Array.isArray(raw)) count = String(raw.length);
  } catch {
    count = '?';
  }
  const bytes = row.payload.length;
  const size = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
  return `${new Date(row.createdAt).toLocaleString()} · ${count} items · ${size}`;
}

function importSummary(
  imported: number,
  skipped: number,
  overwritten: number,
  duplicated: number,
  invalid: number,
  invalidLists = 0,
  listCounts?: { imported: number; skipped: number; overwritten: number; duplicated: number },
): string {
  const summary = `Imported ${imported} items · skipped ${skipped} · overwritten ${overwritten} · duplicated ${duplicated}`;
  const withInvalid = invalid > 0 ? `${summary} · invalid ${invalid}` : summary;
  const withInvalidLists =
    invalidLists > 0 ? `${withInvalid} · invalid lists ${invalidLists}` : withInvalid;
  return listCounts
    ? `${withInvalidLists} · lists imported ${listCounts.imported} · lists skipped ${listCounts.skipped} · lists overwritten ${listCounts.overwritten} · lists duplicated ${listCounts.duplicated}`
    : withInvalidLists;
}

export function SettingsView() {
  const items = useItems(true);
  const lists = useLists();
  const settings = useSetting<AppSettings>('app', DEFAULT_SETTINGS);
  const storagePersistence = useSetting<StoragePersistenceState>(
    STORAGE_PERSISTENCE_KEY,
    DEFAULT_STORAGE_PERSISTENCE_STATE,
  );
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const textSize = useUiStore((s) => s.textSize);
  const setTextSize = useUiStore((s) => s.setTextSize);
  const pushToast = useUiStore((s) => s.pushToast);
  const setHelpOpen = useUiStore((s) => s.setHelpOpen);
  const [strategy, setStrategy] = useState<ImportStrategy>('skip');
  const [backupCount, setBackupCount] = useState(0);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [restoreTarget, setRestoreTarget] = useState<Snapshot | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Snapshot | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmSample, setConfirmSample] = useState(false);
  const [importReport, setImportReport] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [permission, setPermission] = useState<string>('default');
  const importDoneRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void backupRepo.all().then((rows) => {
      setSnapshots(rows);
      setBackupCount(rows.length);
    });
    if (typeof Notification !== 'undefined') setPermission(Notification.permission);
  }, [items.length]);

  const persist = async (patch: Partial<AppSettings>) => {
    await settingsRepo.merge<AppSettings>('app', patch, DEFAULT_SETTINGS);
  };

  // Record here, not in downloadFile (lib/backup.ts stays pure, no Dexie):
  // the three export handlers are the single feature-layer choke point.
  const recordExport = () => void persist({ lastExportAt: Date.now() });

  // Storage-full action reaches the Data section's export controls (#49).
  const settingsDataRef = useRef<HTMLElement>(null);
  const gotoDataSection = () => {
    if (settingsDataRef.current) {
      settingsDataRef.current.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      settingsDataRef.current.focus?.({ preventScroll: true });
    } else if (typeof window !== 'undefined') {
      window.location.hash = '#/settings';
    }
  };
  /** True when the error was quota (toast already raised, action attached). */
  const notifyQuota = (error: unknown): boolean =>
    notifyQuotaExceeded(error, { label: 'Export backup', onAction: gotoDataSection });

  const exportJSON = () => {
    const payload = buildBackup(items, lists);
    downloadFile(
      timestampedName('eisenmatrix-backup', 'json'),
      backupToJSON(payload),
      'application/json',
    );
    recordExport();
    pushToast({ message: 'JSON backup downloaded', tone: 'success' });
  };

  const exportCSV = () => {
    downloadFile(timestampedName('eisenmatrix-items', 'csv'), itemsToCSV(items), 'text/csv');
    recordExport();
  };

  const exportICS = () => {
    const { ics, skipped } = itemsToICSWithSkipped(items);
    downloadFile(timestampedName('eisenmatrix-calendar', 'ics'), ics, 'text/calendar');
    recordExport();
    if (skipped > 0) {
      pushToast({
        message: `Calendar exported — ${skipped} item${skipped === 1 ? '' : 's'} skipped (no valid start date)`,
        tone: 'error',
      });
    }
  };

  const refreshSnapshots = async () => {
    const rows = await backupRepo.all();
    setSnapshots(rows);
    setBackupCount(rows.length);
  };

  const createSnapshot = async () => {
    try {
      await backupRepo.add('manual', JSON.stringify(buildBackup(items, lists)));
    } catch (error) {
      if (!notifyQuota(error))
        pushToast({ message: `Snapshot failed: ${describeError(error)}`, tone: 'error' });
      return;
    }
    await backupRepo.prune(5);
    await refreshSnapshots();
    pushToast({ message: 'Snapshot saved on this device', tone: 'success' });
  };

  const dismissStorageWarning = async () => {
    await settingsRepo.set(STORAGE_PERSISTENCE_KEY, {
      persisted: storagePersistence.persisted,
      dismissed: true,
    } satisfies StoragePersistenceState);
  };

  const restoreSnapshot = async () => {
    if (!restoreTarget) return;
    try {
      const parsed = parseBackup(restoreTarget.payload);
      if (parsed.invalid > 0) throw new Error(`Snapshot has ${parsed.invalid} invalid item(s)`);
      await backupRepo.add('pre-restore', JSON.stringify(buildBackup(items, lists)));
      await dataRepo.replaceBoth(parsed.items.map(normalizeItem), parsed.lists);
    } catch (error) {
      if (!notifyQuota(error))
        pushToast({ message: `Restore failed: ${describeError(error)}`, tone: 'error' });
      return;
    }
    setRestoreTarget(null);
    await refreshSnapshots();
    pushToast({ message: 'Snapshot restored', tone: 'success' });
  };

  const deleteSnapshot = async () => {
    if (!deleteTarget?.id) return;
    try {
      await backupRepo.remove(deleteTarget.id);
    } catch (error) {
      if (!notifyQuota(error))
        pushToast({ message: `Delete failed: ${describeError(error)}`, tone: 'error' });
      return;
    }
    setDeleteTarget(null);
    await refreshSnapshots();
    pushToast({ message: 'Snapshot deleted', tone: 'success' });
  };

  const rollbackSnapshot = async (snapshotPayload: string): Promise<boolean> => {
    try {
      const restored = parseBackup(snapshotPayload);
      await dataRepo.replaceBoth(restored.items.map(normalizeItem), restored.lists);
      return true;
    } catch (rollbackError) {
      traceFailure('Import rollback failed; pre-import snapshot kept.', rollbackError);
      return false;
    }
  };

  const planFor = (s: ImportStrategy) => {
    if (!pendingImport) return null;
    const listMerge =
      pendingImport.kind === 'json' ? mergeImportedLists(lists, pendingImport.lists, s) : null;
    const incoming = pendingImport.items.map((item) =>
      item.listId && listMerge?.idMap.has(item.listId)
        ? { ...item, listId: listMerge.idMap.get(item.listId)! }
        : item,
    );
    return { listMerge, plan: planImport(items, incoming, s, pendingImport.invalid) };
  };

  const importJSON = async () => {
    try {
      const file = await pickFile('application/json,.json');
      if (!file) return;
      assertImportFileSize(file);
      const parsed = parseBackup(await readTextFile(file));
      setPendingImport({
        kind: 'json',
        items: parsed.items.map(normalizeItem),
        lists: parsed.lists,
        invalid: parsed.invalid,
        invalidLists: parsed.invalidLists,
        skippedBlank: 0,
      });
    } catch (error) {
      pushToast({ message: `Import failed: ${describeError(error)}`, tone: 'error' });
    }
  };

  const importCSV = async () => {
    try {
      const file = await pickFile('.csv,text/csv');
      if (!file) return;
      assertImportFileSize(file);
      const { items: parsedItems, skippedBlank, invalid } = csvToItems(await readTextFile(file));
      setPendingImport({
        kind: 'csv',
        items: parsedItems.map(normalizeItem),
        lists: [],
        invalid,
        invalidLists: 0,
        skippedBlank,
      });
    } catch (error) {
      pushToast({ message: `Import failed: ${describeError(error)}`, tone: 'error' });
    }
  };

  const confirmImport = async () => {
    if (!pendingImport) return;
    const pending = pendingImport;
    let snapshotPayload: string | null = null;
    let rolledBack = false;
    try {
      const planned = planFor(strategy);
      if (!planned) return;
      const { listMerge, plan } = planned;
      snapshotPayload = JSON.stringify(buildBackup(items, lists));
      await backupRepo.add('pre-import', snapshotPayload);
      await backupRepo.prune(5);
      if (listMerge?.toPut.length) await listRepo.createMany(listMerge.toPut);
      await itemRepo.createMany(plan.merge.toPut);
      setPendingImport(null);
      const m = plan.merge;
      const listCounts =
        listMerge && pending.lists.length
          ? {
              imported: listMerge.toPut.length,
              skipped: listMerge.skipped,
              overwritten: listMerge.overwritten,
              duplicated: listMerge.duplicated,
            }
          : undefined;
      setImportReport(
        importSummary(
          m.toPut.length,
          m.skipped + pending.skippedBlank,
          m.overwritten,
          m.duplicated,
          pending.invalid,
          pending.invalidLists,
          listCounts,
        ),
      );
      pushToast({
        message: pending.kind === 'csv' ? 'CSV imported' : 'Backup imported',
        tone: 'success',
      });
    } catch (error) {
      // Failed confirm can leave lists written but no items (or vice versa);
      // restore the pre-import snapshot in one transaction (#49). The snapshot
      // row stays — if rollback is refused it remains the last known-good copy.
      if (snapshotPayload !== null) {
        rolledBack = await rollbackSnapshot(snapshotPayload);
      }
      const quotaNotified = notifyQuota(error);
      if (rolledBack) {
        if (quotaNotified) {
          setImportReport(`${QUOTA_MESSAGE} Import rolled back — your previous data is unchanged.`);
        } else {
          pushToast({ message: `Import failed: ${describeError(error)}`, tone: 'error' });
          traceFailure('Import rolled back; previous data unchanged.', error);
        }
      } else if (snapshotPayload !== null) {
        pushToast({
          message: `Import failed and could not be rolled back: ${describeError(error)}. Your pre-import snapshot is still in Settings → Data.`,
          tone: 'error',
        });
      } else if (!quotaNotified) {
        pushToast({ message: `Import failed: ${describeError(error)}`, tone: 'error' });
      }
    }
  };

  const rerunMigration = async () => {
    let previousMarker: unknown = null;
    try {
      previousMarker = await settingsRepo.get(LEGACY_MIGRATION_KEY, null);
      await settingsRepo.remove(LEGACY_MIGRATION_KEY);
      const result = await runLegacyMigration();
      pushToast({
        message: result.migrated
          ? `Migrated ${result.count} legacy items`
          : 'No legacy data found (or already imported)',
        tone: 'info',
      });
    } catch (error) {
      if (previousMarker) {
        await settingsRepo
          .set(LEGACY_MIGRATION_KEY, previousMarker)
          .catch((restoreError) =>
            traceFailure('Legacy migration marker could not be restored.', restoreError, 'debug'),
          );
      }
      pushToast({ message: `Migration failed: ${describeError(error)}`, tone: 'error' });
      notifyQuota(error);
    }
  };

  const resetAll = async () => {
    try {
      await resetRepo.clearUserData();
    } catch (error) {
      if (!notifyQuota(error))
        pushToast({ message: `Reset failed: ${describeError(error)}`, tone: 'error' });
      return;
    }
    setConfirmReset(false);
    pushToast({ message: 'All data cleared', tone: 'info' });
  };

  const loadSample = async () => {
    try {
      const count = await loadSampleData();
      setConfirmSample(false);
      pushToast({ message: `Loaded ${count} sample items`, tone: 'success' });
    } catch (error) {
      if (!notifyQuota(error))
        pushToast({ message: `Sample data failed: ${describeError(error)}`, tone: 'error' });
    }
  };

  const setNotifications = async (on: boolean) => {
    if (!on) {
      await persist({ notificationsEnabled: false });
      return;
    }
    if (typeof Notification === 'undefined') {
      pushToast({ message: 'Notifications are not supported in this browser', tone: 'error' });
      return;
    }
    const result = await Notification.requestPermission();
    setPermission(result);
    await persist({ notificationsEnabled: result === 'granted' });
    if (result === 'denied') {
      pushToast({
        message:
          'Browser blocked notifications — re-allow them for this site in your browser settings',
        tone: 'error',
      });
    } else if (result !== 'granted') {
      pushToast({
        message: 'Device notifications stay off without browser permission',
        tone: 'error',
      });
    }
  };

  // `??` covers rows stored before these fields existed.
  const lastExportAt = settings.lastExportAt ?? null;
  const newestSnapshotAt = snapshots.reduce<number | null>(
    (max, row) => (max === null || row.createdAt > max ? row.createdAt : max),
    null,
  );
  const effectiveLastBackupAt =
    lastExportAt === null
      ? newestSnapshotAt
      : newestSnapshotAt === null
        ? lastExportAt
        : Math.max(lastExportAt, newestSnapshotAt);
  const lastBackupLabel =
    effectiveLastBackupAt != null
      ? `Last backup ${new Date(effectiveLastBackupAt).toLocaleString()}`
      : 'No file backup yet';
  const backupStale =
    effectiveLastBackupAt == null ||
    calendarDaysBetween(new Date(effectiveLastBackupAt), new Date()) > 30;
  const dismissedAt = settings.backupNudgeDismissedAt ?? null;
  // Dismissal covers this backup episode only; a later backup re-arms the nudge.
  const backupNudgeDismissed =
    dismissedAt != null && (effectiveLastBackupAt == null || dismissedAt >= effectiveLastBackupAt);
  const showBackupNudge = backupStale && !backupNudgeDismissed;
  const dismissBackupNudge = () => void persist({ backupNudgeDismissedAt: Date.now() });
  const preview = pendingImport ? planFor(strategy) : null;
  const previewLines = preview
    ? [
        `Will import ${preview.plan.merge.toPut.length} · skip ${preview.plan.merge.skipped + pendingImport!.skippedBlank} · overwrite ${preview.plan.merge.overwritten} · duplicate ${preview.plan.merge.duplicated}`,
        `By kind: ${
          Object.entries(preview.plan.byKind)
            .map(([k, v]) => `${k} ${v}`)
            .join(' · ') || 'none'
        }`,
        `Invalid: ${preview.plan.invalid}${pendingImport!.invalidLists ? ` · invalid lists ${pendingImport!.invalidLists}` : ''}`,
        `Possible duplicates: ${preview.plan.possibleDuplicates.length}${preview.plan.possibleDuplicates.length ? ` (${preview.plan.possibleDuplicates.map((i) => i.title).join(', ')})` : ''}`,
        preview.plan.firstTitles.length
          ? `First items: ${preview.plan.firstTitles.join(', ')}`
          : '',
      ].filter(Boolean)
    : [];

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-bold text-fg">Settings</h1>

      <section className="card p-4">
        <h2 className="mb-3 text-sm font-semibold text-fg">Appearance</h2>
        <Field label="Theme">
          <div className="flex gap-1 rounded-lg border border-border p-1">
            {(['system', 'light', 'dark'] as ThemePreference[]).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setTheme(option)}
                aria-pressed={theme === option}
                className={cn(
                  'flex-1 rounded-md px-3 py-1.5 text-sm font-medium capitalize',
                  theme === option ? 'bg-accent text-accent-fg' : 'text-muted hover:text-fg',
                )}
              >
                {option}
              </button>
            ))}
          </div>
        </Field>
        <div className="mt-3">
          <Field label="Text size">
            <Select
              value={textSize}
              onChange={(e) => setTextSize(e.target.value as TextSizePreference)}
              options={[
                { value: 'normal', label: 'Normal' },
                { value: 'large', label: 'Large' },
                { value: 'xl', label: 'Extra-large' },
              ]}
            />
          </Field>
        </div>
        <div className="mt-3">
          <Field label="Default view">
            <Select
              value={resolveDefaultView(settings.defaultView).slice(1)}
              onChange={(e) => void persist({ defaultView: e.target.value })}
              options={DEFAULT_VIEW_ITEMS.map((item) => ({
                value: item.to.slice(1),
                label: item.label,
              }))}
            />
          </Field>
        </div>
        <div className="mt-3">
          <Field label="Week starts on">
            <Select
              value={String(settings.weekStartsOn)}
              onChange={(e) => void persist({ weekStartsOn: Number(e.target.value) as 0 | 1 })}
              options={[
                { value: '1', label: 'Monday' },
                { value: '0', label: 'Sunday' },
              ]}
            />
          </Field>
        </div>
      </section>

      <section className="card space-y-3 p-4">
        <h2 className="text-sm font-semibold text-fg">Notifications</h2>
        <div className="flex items-center justify-between gap-4">
          <div className="text-sm">
            <div className="text-fg">Device notifications</div>
            <div className="text-xs text-muted">
              Permission: <span className="font-medium">{permission}</span>. While this app is open,
              reminders and the digest show as in-app banners; this switch controls device
              notifications only. If the permission prompt was blocked, re-allow notifications for
              this site in your browser's site settings. Without a push server, background delivery
              depends on your OS and is best-effort.
            </div>
          </div>
          <Toggle
            checked={settings.notificationsEnabled}
            label="Device notifications"
            onChange={(on) => void setNotifications(on)}
          />
        </div>
        <div className="flex items-center justify-between">
          <div className="text-sm">
            <div className="text-fg">Daily digest</div>
            <div className="text-xs text-muted">
              Pending today, overdue items, bills due in next 7 days, and habits left today.
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="time"
              className="input w-36"
              aria-label="Daily digest time"
              value={settings.digestTime}
              onChange={(e) => void persist({ digestTime: e.target.value })}
            />
            <Toggle
              checked={settings.digestEnabled}
              label="Daily digest"
              onChange={(on) => void persist({ digestEnabled: on })}
            />
          </div>
        </div>
        <Field label="Quiet hours">
          <div className="flex items-center gap-2">
            <input
              type="time"
              className="input w-36"
              aria-label="Quiet hours start"
              value={settings.quietHoursStart ?? ''}
              disabled={settings.quietHoursStart == null}
              onChange={(e) =>
                void persist({
                  quietHoursStart: e.target.value,
                  quietHoursEnd: settings.quietHoursEnd ?? '07:00',
                })
              }
            />
            <input
              type="time"
              className="input w-36"
              aria-label="Quiet hours end"
              value={settings.quietHoursEnd ?? ''}
              disabled={settings.quietHoursEnd == null}
              onChange={(e) => void persist({ quietHoursEnd: e.target.value })}
            />
            <Toggle
              checked={settings.quietHoursStart != null}
              label="Quiet hours"
              onChange={(on) =>
                void persist(
                  on
                    ? { quietHoursStart: '22:00', quietHoursEnd: '07:00' }
                    : { quietHoursStart: null, quietHoursEnd: null },
                )
              }
            />
          </div>
        </Field>
        <Field label="Notification preview">
          <Select
            aria-label="Notification preview"
            value={settings.notificationPreview ?? 'full'}
            onChange={(e) =>
              void persist({ notificationPreview: e.target.value as NotificationPreviewLevel })
            }
            options={[
              { value: 'full', label: 'Full' },
              { value: 'title', label: 'Title only' },
              { value: 'generic', label: 'Generic' },
            ]}
          />
        </Field>
      </section>

      <RemindersCentre />

      <section ref={settingsDataRef} tabIndex={-1} className="card scroll-mt-4 space-y-3 p-4">
        <h2 className="text-sm font-semibold text-fg">Data</h2>
        <p className="text-xs text-muted">
          {items.length} items · {lists.length} lists · {backupCount} local snapshots · backup
          format v{BACKUP_VERSION} · {lastBackupLabel}
        </p>

        {!storagePersistence.persisted && !storagePersistence.dismissed ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300"
          >
            <span>
              Your browser may clear this app&apos;s data under storage pressure — export a backup
              to keep your data safe.
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void dismissStorageWarning()}
              aria-label="Dismiss storage warning"
            >
              Dismiss
            </Button>
          </div>
        ) : null}

        {showBackupNudge ? (
          <div
            role="alert"
            className={cn(
              'flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs',
              'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300',
            )}
          >
            <span>
              {effectiveLastBackupAt == null
                ? 'No file backup yet — export one to keep your data safe.'
                : 'Your last backup was over 30 days ago — export a new one to keep your data safe.'}
            </span>
            <span className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={exportJSON}
                aria-label="Export backup now"
              >
                <Download size={14} /> Export JSON
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={dismissBackupNudge}
                aria-label="Dismiss backup reminder"
              >
                Dismiss
              </Button>
            </span>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={exportJSON}>
            <FileJson size={14} /> Export JSON
          </Button>
          <Button variant="outline" size="sm" onClick={exportCSV}>
            <FileSpreadsheet size={14} /> Export CSV
          </Button>
          <Button variant="outline" size="sm" onClick={exportICS}>
            <CalendarClock size={14} /> Export ICS
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void createSnapshot()}>
            <Download size={14} /> Save snapshot
          </Button>
        </div>

        {snapshots.length === 0 ? (
          <p className="text-xs text-muted">
            No local snapshots yet. Save one to restore it later.
          </p>
        ) : (
          <ul className="space-y-2">
            {snapshots.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-elevated px-3 py-2"
              >
                <span className="text-xs text-muted">{snapshotMeta(row)}</span>
                <span className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setRestoreTarget(row)}>
                    Restore
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(row)}>
                    <Trash2 size={14} /> Delete
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
          <Field label="On import conflict" className="w-48">
            <Select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as ImportStrategy)}
              options={[
                { value: 'skip', label: 'Skip existing' },
                { value: 'overwrite', label: 'Overwrite existing' },
                { value: 'duplicate', label: 'Keep both (new id)' },
              ]}
            />
          </Field>
          <Button variant="outline" size="sm" onClick={() => void importJSON()}>
            <Upload size={14} /> Import JSON
          </Button>
          <Button variant="outline" size="sm" onClick={() => void importCSV()}>
            <Upload size={14} /> Import CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => setConfirmSample(true)}>
            <Sparkles size={14} /> Load sample data
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button variant="ghost" size="sm" onClick={() => void rerunMigration()}>
            <RefreshCw size={14} /> Re-run legacy import
          </Button>
          <span className="text-xs text-muted">
            Current migration version {LEGACY_MIGRATION_VERSION}. Raw v1 data is always kept at
            <code className="mx-1 rounded bg-elevated px-1">eisenmatrix-tasks.v1.bak</code>.
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button variant="danger" size="sm" onClick={() => setConfirmReset(true)}>
            <Trash2 size={14} /> Reset all data
          </Button>
        </div>
      </section>

      <section className="card p-4">
        <h2 className="mb-2 text-sm font-semibold text-fg">About</h2>
        <p className="text-xs text-muted">
          EisenMatrix Calendar is local-first and 100% static. Everything lives in IndexedDB on this
          device; there is no account and no server. Install it from your browser to use it offline.
        </p>
        <div className="mt-3">
          <Button variant="outline" size="sm" onClick={() => setHelpOpen(true)}>
            Quick-add syntax & help
          </Button>
        </div>
      </section>

      <Dialog
        open={!!importReport}
        onClose={() => setImportReport(null)}
        title={importReport?.startsWith(QUOTA_MESSAGE) ? 'Import rolled back' : 'Import complete'}
        initialFocusRef={importDoneRef}
        footer={
          <div className="flex justify-end">
            <Button ref={importDoneRef} variant="primary" onClick={() => setImportReport(null)}>
              Done
            </Button>
          </div>
        }
      >
        <p className="text-sm text-muted">{importReport}</p>
      </Dialog>

      <Dialog
        open={!!pendingImport && !!preview}
        onClose={() => setPendingImport(null)}
        title="Preview import"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPendingImport(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void confirmImport()}>
              Confirm import
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm text-muted">
          {previewLines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          <Field label="On import conflict">
            <Select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as ImportStrategy)}
              options={[
                { value: 'skip', label: 'Skip existing' },
                { value: 'overwrite', label: 'Overwrite existing' },
                { value: 'duplicate', label: 'Keep both (new id)' },
              ]}
            />
          </Field>
        </div>
      </Dialog>

      <ConfirmDialog
        open={!!restoreTarget}
        title="Restore snapshot?"
        message={
          restoreTarget
            ? `Replace all current data with this snapshot from ${new Date(restoreTarget.createdAt).toLocaleString()}? A safety snapshot of current data will be saved first.`
            : ''
        }
        confirmLabel="Restore"
        danger
        onConfirm={() => void restoreSnapshot()}
        onCancel={() => setRestoreTarget(null)}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete snapshot?"
        message={
          deleteTarget
            ? `Delete the snapshot from ${new Date(deleteTarget.createdAt).toLocaleString()}? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete"
        danger
        onConfirm={() => void deleteSnapshot()}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={confirmSample}
        title="Load sample data?"
        message={`Add ${buildSampleItems().length} sample items (tasks, habits, bills, a goal and notes)? Existing items are kept; loading twice replaces the same sample items instead of duplicating them.`}
        confirmLabel="Load sample data"
        onConfirm={() => void loadSample()}
        onCancel={() => setConfirmSample(false)}
      />

      <ConfirmDialog
        open={confirmReset}
        title="Reset all data?"
        message="This permanently deletes every item, list and reminder log on this device. Export a backup first if you need one."
        confirmLabel="Delete everything"
        danger
        onConfirm={() => void resetAll()}
        onCancel={() => setConfirmReset(false)}
      />
    </div>
  );
}
