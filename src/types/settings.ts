export type ThemePreference = 'system' | 'light' | 'dark';

import type { Filters } from '@/store/useUiStore';

export interface SavedFilterView {
  id: string;
  name: string;
  filters: Filters;
}

/** Root font-size scaling: normal (100%), large (112.5%), xl (125%). */
export type TextSizePreference = 'normal' | 'large' | 'xl';

/** Unknown/legacy values (blobs predating `textSize`) fall back to `normal`. */
export function normalizeTextSize(value: unknown): TextSizePreference {
  return value === 'large' || value === 'xl' ? value : 'normal';
}

export type CalendarMode = 'day' | 'week' | 'month' | 'year';

/** Lock-screen preview detail: `full`, `title` (time hidden), or `generic`. */
export type NotificationPreviewLevel = 'full' | 'title' | 'generic';

export interface Settings {
  key: string;
  value: unknown;
}

export interface PaletteRecent {
  itemId: string;
  at: number;
}

export interface AppSettings {
  theme: ThemePreference;
  textSize: TextSizePreference;
  weekStartsOn: 0 | 1;
  digestEnabled: boolean;
  /** `HH:mm` local time for the daily digest. */
  digestTime: string;
  /**
   * Opt-in gate for OS/browser device notifications. When false, reminders and
   * the digest are delivered as in-app banners only. Installations that already
   * held browser permission get it seeded once by
   * `runNotificationGateMigration`, so the gate never silently revokes an
   * existing grant.
   */
  notificationsEnabled: boolean;
  /** `HH:mm` local quiet-hours window (overnight wrap ok); `null`/absent/equal = off. */
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
  /** Lock-screen preview detail for device notifications; in-app toasts unaffected. */
  notificationPreview?: NotificationPreviewLevel;
  defaultView: string;
  calendarMode: CalendarMode;
  /** Local `YYYY-MM-DD` calendar anchor; `''` means today. Day mode ignores it on remount. */
  calendarAnchor: string;
  matrixHideDone: boolean;
  /** Epoch ms of last JSON/CSV/ICS file export; `null` until first export. */
  lastExportAt: number | null;
  /** Epoch ms when the stale-backup nudge was dismissed for the current backup episode. */
  backupNudgeDismissedAt: number | null;
  /** Epoch ms when the first-run Get Started checklist was dismissed (or sample data loaded). */
  onboardingDismissedAt: number | null;
  /** Last-opened items for the command palette, newest first, max 5. Absent in legacy installs. */
  paletteRecents?: PaletteRecent[];
  savedFilters?: SavedFilterView[];
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  textSize: 'normal',
  weekStartsOn: 1,
  digestEnabled: false,
  digestTime: '08:00',
  notificationsEnabled: false,
  quietHoursStart: null,
  quietHoursEnd: null,
  notificationPreview: 'full',
  defaultView: 'today',
  calendarMode: 'month',
  calendarAnchor: '',
  matrixHideDone: true,
  lastExportAt: null,
  backupNudgeDismissedAt: null,
  onboardingDismissedAt: null,
  paletteRecents: [],
  savedFilters: [],
};

export interface SettingsKey {
  app: AppSettings;
  migration: { completedAt: number; version: number; legacyCount: number };
}
