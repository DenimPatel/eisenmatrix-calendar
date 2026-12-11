import { create } from 'zustand';
import type {
  AppSettings,
  Item,
  ItemKind,
  ItemStatus,
  Priority,
  TextSizePreference,
  ThemePreference,
} from '@/types';
import { DEFAULT_SETTINGS } from '@/types';
import { itemRepo, settingsRepo } from '@/db/repository';
import { newId } from '@/lib/id';

export interface ToastAction {
  label: string;
  onAction: () => void | Promise<void>;
}

export interface Toast {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  actions?: ToastAction[];
  duration: number;
}

export const TOAST_DURATION_MS = 4000;
/** Actionable (Undo/destructive) toasts: long enough to read and tap Undo. */
export const UNDO_TOAST_DURATION_MS = 10_000;
/** Visible stack cap; overflow dismisses the oldest toast, never an undo entry. */
export const MAX_VISIBLE_TOASTS = 3;

export interface UndoEntry {
  id: string;
  label: string;
  run: () => Promise<void> | void;
}

export interface EditorState {
  open: boolean;
  item: Item | null;
  occurrenceKey: string | null;
  splitMode: 'occurrence' | 'future' | 'all';
}

export interface Filters {
  search: string;
  kinds: ItemKind[];
  statuses: ItemStatus[];
  priorities: Priority[];
  listId: string | null;
  tags: string[];
  datePreset: 'overdue' | 'today' | 'week' | 'nodate' | null;
}

export interface OverlayState {
  commandOpen: boolean;
  quickAddOpen: boolean;
  shortcutsOpen: boolean;
  helpOpen: boolean;
  editor: EditorState;
}

interface UiState {
  theme: ThemePreference;
  textSize: TextSizePreference;
  sidebarCollapsed: boolean;
  commandOpen: boolean;
  quickAddOpen: boolean;
  shortcutsOpen: boolean;
  helpOpen: boolean;
  editor: EditorState;
  overlayStack: string[];
  filters: Filters;
  toasts: Toast[];
  undoStack: UndoEntry[];

  setTheme: (theme: ThemePreference) => void;
  setTextSize: (textSize: TextSizePreference) => void;
  toggleSidebar: () => void;
  setCommandOpen: (open: boolean) => void;
  setQuickAddOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  registerOverlay: (id: string) => void;
  unregisterOverlay: (id: string) => void;
  isTopOverlay: (id: string) => boolean;

  openEditor: (
    item: Item,
    occurrenceKey?: string | null,
    splitMode?: EditorState['splitMode'],
  ) => void;
  closeEditor: () => void;

  setFilters: (patch: Partial<Filters>) => void;
  applyFilters: (filters: Filters) => void;
  resetFilters: () => void;

  pushToast: (toast: Omit<Toast, 'id' | 'duration'> & { duration?: number }) => string;
  dismissToast: (id: string) => void;
  pauseToast: (id: string) => void;
  resumeToast: (id: string) => void;
  pushUndo: (entry: Omit<UndoEntry, 'id'>) => string;
  undo: (id?: string) => Promise<boolean>;
  clearUndo: () => void;
}

export const DEFAULT_FILTERS: Filters = {
  search: '',
  kinds: [],
  statuses: [],
  priorities: [],
  listId: null,
  tags: [],
  datePreset: null,
};

/** Any modal layer that owns the screen; global shortcuts must stand down while one is up. */
export function isOverlayOpen(state: OverlayState): boolean {
  return (
    state.commandOpen ||
    state.quickAddOpen ||
    state.shortcutsOpen ||
    state.helpOpen ||
    state.editor.open
  );
}

interface ToastTimer {
  deadline: number;
  remaining: number;
  timer: ReturnType<typeof setTimeout> | null;
  paused: boolean;
}

const toastTimers = new Map<string, ToastTimer>();

/** Best-effort: remember a persisted item as most-recently opened (drafts are skipped). */
async function recordPaletteRecent(itemId: string): Promise<void> {
  try {
    if (!(await itemRepo.get(itemId))) return;
    const settings = await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS);
    const prev = (Array.isArray(settings.paletteRecents) ? settings.paletteRecents : []).filter(
      (r) => typeof r?.itemId === 'string' && typeof r?.at === 'number' && r.itemId !== itemId,
    );
    const next = [{ itemId, at: Date.now() }, ...prev].slice(0, 5);
    await settingsRepo.merge<AppSettings>('app', { paletteRecents: next }, DEFAULT_SETTINGS);
  } catch {
    return;
  }
}

function removeToastTimer(id: string): void {
  const entry = toastTimers.get(id);
  if (entry?.timer) clearTimeout(entry.timer);
  toastTimers.delete(id);
}

function scheduleToast(id: string, ms: number): void {
  const existing = toastTimers.get(id);
  if (existing?.timer) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    toastTimers.delete(id);
    useUiStore.getState().dismissToast(id);
  }, ms);
  toastTimers.set(id, { deadline: Date.now() + ms, remaining: ms, timer, paused: false });
}

function pauseToastTimer(id: string): void {
  const entry = toastTimers.get(id);
  if (!entry || entry.paused) return;
  entry.remaining = Math.max(0, entry.deadline - Date.now());
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  entry.paused = true;
}

function resumeToastTimer(id: string): void {
  const entry = toastTimers.get(id);
  if (!entry || !entry.paused) return;
  scheduleToast(id, entry.remaining);
}

export const useUiStore = create<UiState>((set, get) => ({
  theme: 'system',
  textSize: 'normal',
  sidebarCollapsed: false,
  commandOpen: false,
  quickAddOpen: false,
  shortcutsOpen: false,
  helpOpen: false,
  editor: { open: false, item: null, occurrenceKey: null, splitMode: 'all' },
  overlayStack: [],
  filters: { ...DEFAULT_FILTERS },
  toasts: [],
  undoStack: [],

  setTheme: (theme) => set({ theme }),
  setTextSize: (textSize) => set({ textSize }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  setQuickAddOpen: (quickAddOpen) => set({ quickAddOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),

  registerOverlay: (id) =>
    set((s) => ({
      overlayStack: s.overlayStack.includes(id) ? s.overlayStack : [...s.overlayStack, id],
    })),
  unregisterOverlay: (id) =>
    set((s) => ({ overlayStack: s.overlayStack.filter((entry) => entry !== id) })),
  isTopOverlay: (id) => {
    const stack = get().overlayStack;
    return stack.length > 0 && stack[stack.length - 1] === id;
  },

  openEditor: (item, occurrenceKey = null, splitMode = 'all') => {
    set({ editor: { open: true, item, occurrenceKey, splitMode } });
    void recordPaletteRecent(item.id);
  },
  closeEditor: () =>
    set({ editor: { open: false, item: null, occurrenceKey: null, splitMode: 'all' } }),

  setFilters: (patch) => set((s) => ({ filters: { ...s.filters, ...patch } })),
  applyFilters: (filters) =>
    set({
      filters: {
        ...filters,
        kinds: [...filters.kinds],
        statuses: [...filters.statuses],
        priorities: [...filters.priorities],
        tags: [...filters.tags],
      },
    }),
  resetFilters: () => set({ filters: { ...DEFAULT_FILTERS } }),

  pushToast: (toast) => {
    const id = newId();
    // Actionable toasts default long; an explicit duration (incl. 0 = sticky) always wins.
    const duration =
      toast.duration ??
      (toast.onAction || toast.actions?.length ? UNDO_TOAST_DURATION_MS : TOAST_DURATION_MS);
    const next = [...get().toasts, { ...toast, id, duration }];
    // Oldest-first cap on the visible stack only; the undo stack keeps its entries.
    for (const evicted of next.splice(0, Math.max(0, next.length - MAX_VISIBLE_TOASTS))) {
      removeToastTimer(evicted.id);
    }
    set({ toasts: next });
    if (duration > 0) scheduleToast(id, duration);
    return id;
  },

  dismissToast: (id) => {
    removeToastTimer(id);
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  pauseToast: (id) => pauseToastTimer(id),

  resumeToast: (id) => resumeToastTimer(id),

  pushUndo: (entry) => {
    const full: UndoEntry = { ...entry, id: newId() };
    set((s) => ({ undoStack: [...s.undoStack.slice(-24), full] }));
    return full.id;
  },

  undo: async (id?: string) => {
    const stack = get().undoStack;
    if (!stack.length) return false;
    // A toast's Undo carries the id of the entry its own action pushed, so it reverts that
    // entry and never whatever happens to sit on top. An id that is no longer on the stack
    // (evicted by the 25-entry cap, or already undone) is a safe no-op.
    const index = id === undefined ? stack.length - 1 : stack.findIndex((e) => e.id === id);
    if (index < 0) return false;
    const entry = stack[index];
    set({ undoStack: stack.filter((_, i) => i !== index) });
    await entry.run();
    return true;
  },

  clearUndo: () => set({ undoStack: [] }),
}));
