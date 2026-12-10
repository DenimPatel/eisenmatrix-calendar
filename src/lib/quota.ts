import { useUiStore } from '@/store/useUiStore';
import { traceFailure } from './failureTrace';

/**
 * Recognise an IndexedDB quota rejection. Dexie wraps the browser's DOMException
 * into its own error (`name` preserved, `.inner` set), and `bulkPut` failures
 * arrive as a `BulkError` whose `failures` hold the per-row errors — so the
 * check duck-types the name/code and unwraps `inner`/`failures`, never relying
 * on `instanceof DOMException` alone.
 */
export function isQuotaExceeded(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const seen = new Set<object>();
  const queue: unknown[] = [error];
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const { name, code, inner, failures, message } = current as {
      name?: unknown;
      code?: unknown;
      inner?: unknown;
      failures?: unknown;
      message?: unknown;
    };
    if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
    if (code === 22 && name !== 'AbortError') return true;
    if (typeof message === 'string' && /quota/i.test(message)) return true;
    if (inner) queue.push(inner);
    if (Array.isArray(failures)) queue.push(...failures);
  }
  return false;
}

/** Actionable copy for a full origin: calm, no data-loss claim, points at the fix. */
export const QUOTA_MESSAGE =
  'Storage is full — export a backup in Settings → Data, then remove old items. Your saved data is intact.';

let reportedQuota = false;

/** Clears the once-per-session dedupe; tests use it to isolate the quota toast. */
export function resetQuotaNotifications(): void {
  reportedQuota = false;
}

/**
 * Raise the storage-full toast once per session. `action` (Settings export,
 * #49/#3) rides along when the caller supplies one; itemActions paths have no
 * export handler in scope, so they use the plain message. Returns true when
 * the error was a quota failure, so callers can skip their generic message;
 * the caller still rethrows so no success is claimed.
 */
export function notifyQuotaExceeded(
  error: unknown,
  action?: { label: string; onAction: () => void | Promise<void> },
): boolean {
  if (!isQuotaExceeded(error)) return false;
  traceFailure('Storage quota exceeded', error);
  if (reportedQuota) return true;
  reportedQuota = true;
  useUiStore.getState().pushToast({
    message: QUOTA_MESSAGE,
    tone: 'error',
    ...(action ? { actionLabel: action.label, onAction: action.onAction } : {}),
  });
  return true;
}
