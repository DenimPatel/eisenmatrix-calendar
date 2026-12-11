import { parseLocalDate } from './date';
import { ITEM_KINDS, ITEM_STATUSES } from '@/types';
import type {
  ChecklistEntry,
  Frequency,
  Item,
  ItemKind,
  ItemStatus,
  List,
  ListKind,
  OccurrenceOverride,
  OccurrenceState,
  OccurrenceStatus,
  Priority,
  RecurrenceRule,
  Reminder,
} from '@/types';

const RECURRENCE_FREQUENCIES: Frequency[] = ['daily', 'weekly', 'monthly', 'yearly'];

const OCCURRENCE_STATUSES: OccurrenceStatus[] = ['todo', 'doing', 'done', 'cancelled'];

export function isItemKind(value: unknown): value is ItemKind {
  return typeof value === 'string' && (ITEM_KINDS as string[]).includes(value);
}

export function isItemStatus(value: unknown): value is ItemStatus {
  return typeof value === 'string' && (ITEM_STATUSES as string[]).includes(value);
}

/**
 * Type guard for one item kind. Use it to narrow an `Item` (or the result of a `filter`) so
 * `data` is typed without a cast: `items.filter(isKind('note'))` yields `NoteItem[]`.
 */
export function isKind<K extends ItemKind>(kind: K): (i: Item) => i is Extract<Item, { kind: K }> {
  return (i: Item): i is Extract<Item, { kind: K }> => i.kind === kind;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asPriority(value: unknown): Priority {
  return value === 'high' ? 'high' : 'low';
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidTimeOfDay(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours <= 23 && minutes <= 59;
}

/**
 * Coerce one untrusted reminder entry field-by-field, dropping unknown fields.
 * Numeric/time fields survive only when correctly typed; an entry with no
 * usable trigger (`offsetMinutes`/`absolute` finite, or a valid `timeOfDay`)
 * or no non-empty string `id` is dropped rather than typed as a `Reminder`.
 */
function asReminder(value: unknown): Reminder | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.id !== 'string' || value.id.trim() === '') return null;
  const out: Reminder = { id: value.id };
  if (isFiniteNumber(value.offsetMinutes)) out.offsetMinutes = value.offsetMinutes;
  if (isFiniteNumber(value.absolute)) out.absolute = value.absolute;
  if (isValidTimeOfDay(value.timeOfDay)) out.timeOfDay = value.timeOfDay;
  if (typeof value.label === 'string') out.label = value.label;
  if (
    out.offsetMinutes === undefined &&
    out.absolute === undefined &&
    out.timeOfDay === undefined
  ) {
    return null;
  }
  return out;
}

function asReminders(value: unknown): Reminder[] {
  if (!Array.isArray(value)) return [];
  const out: Reminder[] = [];
  for (const entry of value) {
    const reminder = asReminder(entry);
    if (reminder) out.push(reminder);
  }
  return out;
}

/**
 * Coerce one checklist entry deterministically: non-object entries, a
 * non-string `text`, or a missing/empty `id` drop the entry; `done` survives
 * only when boolean (otherwise `false`); unknown fields are dropped.
 */
function asChecklistEntry(value: unknown): ChecklistEntry | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.id !== 'string' || value.id.trim() === '') return null;
  if (typeof value.text !== 'string') return null;
  return {
    id: value.id,
    text: value.text,
    done: typeof value.done === 'boolean' ? value.done : false,
  };
}

function asChecklist(value: unknown): ChecklistEntry[] {
  if (!Array.isArray(value)) return [];
  const out: ChecklistEntry[] = [];
  for (const entry of value) {
    const checklistEntry = asChecklistEntry(entry);
    if (checklistEntry) out.push(checklistEntry);
  }
  return out;
}

function isOccurrenceStatus(value: unknown): value is OccurrenceStatus {
  return typeof value === 'string' && (OCCURRENCE_STATUSES as string[]).includes(value);
}

/**
 * Coerce one `occurrences` entry: the `status` must be a known occurrence
 * status, `completedAt` must be a finite number or `null`, and `notes` a
 * string; unknown fields are dropped and any mistyped known field drops the
 * whole entry (mirroring `asOccurrenceOverride`).
 */
function asOccurrenceState(value: unknown): OccurrenceState | null {
  if (!isPlainObject(value)) return null;
  if (!isOccurrenceStatus(value.status)) return null;
  const out: OccurrenceState = { status: value.status, completedAt: null };
  if ('completedAt' in value) {
    if (value.completedAt === null) {
      out.completedAt = null;
    } else if (isFiniteNumber(value.completedAt)) {
      out.completedAt = value.completedAt;
    } else {
      return null;
    }
  }
  if ('notes' in value) {
    if (typeof value.notes !== 'string') return null;
    out.notes = value.notes;
  }
  // #70 count habits: a finite non-negative count survives; anything else is
  // ignored (legacy binary behaviour) rather than dropping the whole entry.
  if ('count' in value && isFiniteNumber(value.count) && value.count >= 0)
    out.count = Math.floor(value.count);
  return out;
}

function asOccurrences(value: unknown): Item['occurrences'] {
  if (!isPlainObject(value)) return {};
  const out: Record<string, OccurrenceState> = {};
  for (const [key, entry] of Object.entries(value)) {
    const state = asOccurrenceState(entry);
    if (state) out[key] = state;
  }
  return out;
}

function asNumberArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry))
    : [];
}

/**
 * Coerce one untrusted override entry, dropping unknown fields. Returns `null` when a known
 * field carries the wrong type so the caller can drop the whole override rather than apply a
 * partially-typed one to the occurrence engine.
 */
function asOccurrenceOverride(value: unknown): OccurrenceOverride | null {
  if (!isPlainObject(value)) return null;
  const out: OccurrenceOverride = {};
  if ('start' in value) {
    if (typeof value.start !== 'string') return null;
    out.start = value.start;
  }
  if ('end' in value) {
    if (value.end !== null && typeof value.end !== 'string') return null;
    out.end = value.end;
  }
  if ('allDay' in value) {
    if (typeof value.allDay !== 'boolean') return null;
    out.allDay = value.allDay;
  }
  if ('title' in value) {
    if (typeof value.title !== 'string') return null;
    out.title = value.title;
  }
  if ('notes' in value) {
    if (typeof value.notes !== 'string') return null;
    out.notes = value.notes;
  }
  if ('status' in value) {
    if (!isOccurrenceStatus(value.status)) return null;
    out.status = value.status;
  }
  return out;
}

function asOverrides(value: unknown): Record<string, OccurrenceOverride> {
  if (!isPlainObject(value)) return {};
  const out: Record<string, OccurrenceOverride> = {};
  for (const [key, entry] of Object.entries(value)) {
    const override = asOccurrenceOverride(entry);
    if (override) out[key] = override;
  }
  return out;
}

function isFrequency(value: unknown): value is Frequency {
  return typeof value === 'string' && (RECURRENCE_FREQUENCIES as string[]).includes(value);
}

export type RecurrenceCoercion =
  { ok: true; rule: RecurrenceRule | null } | { ok: false; reason: string };

/**
 * Coerce an untrusted value into a complete `RecurrenceRule`. An absent or non-object value
 * becomes `null` (no recurrence); a rule with an unknown/missing `freq` is flagged so the
 * importing seam can reject the row instead of letting it fall through to the yearly branch.
 */
export function coerceRecurrence(value: unknown): RecurrenceCoercion {
  if (value === undefined || value === null || !isPlainObject(value)) {
    return { ok: true, rule: null };
  }
  if (!isFrequency(value.freq)) {
    return { ok: false, reason: `invalid recurrence frequency "${String(value.freq)}"` };
  }
  const interval = typeof value.interval === 'number' ? value.interval : Number(value.interval);
  const rule: RecurrenceRule = {
    freq: value.freq,
    interval: Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1,
    weekStartsOn: value.weekStartsOn === 0 ? 0 : 1,
    exceptions: asStringArray(value.exceptions),
    overrides: asOverrides(value.overrides),
  };
  const byWeekday = asNumberArray(value.byWeekday);
  if (byWeekday.length) rule.byWeekday = byWeekday;
  const byMonthDay = asNumberArray(value.byMonthDay);
  if (byMonthDay.length) rule.byMonthDay = byMonthDay;
  const byMonth = asNumberArray(value.byMonth);
  if (byMonth.length) rule.byMonth = byMonth;
  if (typeof value.count === 'number' && Number.isFinite(value.count) && value.count >= 0) {
    rule.count = Math.floor(value.count);
  }
  if (typeof value.until === 'string' || value.until === null) rule.until = value.until;
  return { ok: true, rule };
}

export interface ItemShape {
  kind: ItemKind;
  status: ItemStatus;
  urgency: Priority;
  importance: Priority;
  reminders: Reminder[];
  tags: string[];
  checklist: ChecklistEntry[];
  occurrences: Item['occurrences'];
  recurrence: RecurrenceRule | null;
}

/** Coerce the untrusted parts of an item into their expected runtime types. */
export function coerceItemShape(input: unknown): ItemShape {
  const source = isPlainObject(input) ? input : {};
  const recurrence = coerceRecurrence(source.recurrence);
  return {
    kind: isItemKind(source.kind) ? source.kind : 'task',
    status: isItemStatus(source.status) ? source.status : 'todo',
    urgency: asPriority(source.urgency),
    importance: asPriority(source.importance),
    reminders: asReminders(source.reminders),
    tags: asStringArray(source.tags),
    checklist: asChecklist(source.checklist),
    occurrences: asOccurrences(source.occurrences),
    recurrence: recurrence.ok ? recurrence.rule : null,
  };
}

export type ItemValidation = { ok: true; shape: ItemShape } | { ok: false; reason: string };

/** Field-level save errors for editor drafts; an absent key means the field is valid. */
export interface ItemFieldErrors {
  title?: string;
  end?: string;
}

/** Blank titles and inverted ranges a draft must not persist. Unlike `validateItem` (the import
 * shape gate), this reports every offending editor field at once so the UI can tie errors inline. */
export function itemFieldErrors(input: {
  title?: unknown;
  start?: unknown;
  end?: unknown;
}): ItemFieldErrors {
  const errors: ItemFieldErrors = {};
  if (typeof input.title !== 'string' || input.title.trim() === '') {
    errors.title = 'Title is required.';
  }
  const start = typeof input.start === 'string' ? parseLocalDate(input.start) : null;
  const end = typeof input.end === 'string' ? parseLocalDate(input.end) : null;
  if (start && end && end.getTime() < start.getTime()) {
    errors.end = 'End must be on or after start.';
  }
  return errors;
}

/** Reject values that cannot become an item; otherwise return the coerced shape. */
export function validateItem(input: unknown): ItemValidation {
  if (!isPlainObject(input)) return { ok: false, reason: 'not an object' };
  if (typeof input.id !== 'string' || input.id.trim() === '') {
    return { ok: false, reason: 'missing id' };
  }
  const recurrence = coerceRecurrence(input.recurrence);
  if (!recurrence.ok) return { ok: false, reason: recurrence.reason };
  return { ok: true, shape: coerceItemShape(input) };
}

const LIST_KINDS: ListKind[] = ['project', 'shopping', 'area'];

// Semantic colour tokens defined in styles/index.css; `#rrggbb` values are also accepted.
const LIST_COLOR_TOKENS = ['accent', 'q1', 'q2', 'q3', 'q4'];

const MAX_LIST_NAME_LENGTH = 120;

export type ListValidation = { ok: true; shape: List } | { ok: false; reason: string };

function asListKind(value: unknown): ListKind {
  return typeof value === 'string' && (LIST_KINDS as string[]).includes(value)
    ? (value as ListKind)
    : 'project';
}

function asListColor(value: unknown): string {
  if (typeof value !== 'string') return 'accent';
  if (/^#[0-9a-fA-F]{6}$/.test(value) || LIST_COLOR_TOKENS.includes(value)) return value;
  return 'accent';
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Validate one untrusted list row (backup import). A row without a usable
 * `id`/`name` is rejected; every other field falls back to the in-app
 * creation defaults in ListView. The shape is built field-by-field so
 * unknown keys never reach persistence.
 */
export function validateList(input: unknown): ListValidation {
  if (!isPlainObject(input)) return { ok: false, reason: 'not an object' };
  if (typeof input.id !== 'string' || input.id.trim() === '') {
    return { ok: false, reason: 'missing id' };
  }
  if (typeof input.name !== 'string' || input.name.trim() === '') {
    return { ok: false, reason: 'missing name' };
  }
  const name = input.name.trim();
  if (name.length > MAX_LIST_NAME_LENGTH) {
    return { ok: false, reason: 'name too long' };
  }
  const now = Date.now();
  return {
    ok: true,
    shape: {
      id: input.id,
      name,
      kind: asListKind(input.kind),
      color: asListColor(input.color),
      icon: typeof input.icon === 'string' ? input.icon : 'list',
      order: asFiniteNumber(input.order, 0),
      archivedAt:
        typeof input.archivedAt === 'number' && Number.isFinite(input.archivedAt)
          ? input.archivedAt
          : null,
      createdAt: asFiniteNumber(input.createdAt, now),
      updatedAt: asFiniteNumber(input.updatedAt, now),
    },
  };
}
