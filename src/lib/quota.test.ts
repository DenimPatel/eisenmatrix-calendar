import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '@/store/useUiStore';
import {
  isQuotaExceeded,
  notifyQuotaExceeded,
  QUOTA_MESSAGE,
  resetQuotaNotifications,
} from './quota';

function domError(name: string, message = 'boom', code?: number) {
  const error = new DOMException(message, name);
  if (code !== undefined) Object.defineProperty(error, 'code', { value: code });
  return error;
}

beforeEach(() => {
  resetQuotaNotifications();
  useUiStore.setState({ toasts: [] });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isQuotaExceeded', () => {
  it('recognises a QuotaExceededError DOMException', () => {
    expect(isQuotaExceeded(domError('QuotaExceededError', 'full'))).toBe(true);
  });

  it('recognises the Firefox quota name', () => {
    expect(isQuotaExceeded(domError('NS_ERROR_DOM_QUOTA_REACHED'))).toBe(true);
  });

  it('recognises the legacy code 22', () => {
    expect(isQuotaExceeded(domError('SomeLegacyError', 'x', 22))).toBe(true);
  });

  it('recognises a Dexie-wrapped quota error (name kept, inner set)', () => {
    const inner = domError('QuotaExceededError', 'full');
    const wrapped = Object.assign(new Error('QuotaExceededError full'), {
      name: 'QuotaExceededError',
      inner,
    });
    expect(isQuotaExceeded(wrapped)).toBe(true);
  });

  it('recognises a quota failure inside a BulkError', () => {
    const bulk = Object.assign(new Error('items.bulkPut(): 1 of 2 operations failed'), {
      name: 'BulkError',
      failures: [domError('QuotaExceededError', 'full')],
    });
    expect(isQuotaExceeded(bulk)).toBe(true);
  });

  it('recognises quota mentioned in the message', () => {
    expect(isQuotaExceeded(new Error('The quota has been exceeded.'))).toBe(true);
  });

  it('is false for a non-quota DOMException, a plain Error and non-errors', () => {
    expect(isQuotaExceeded(domError('AbortError', 'x', 20))).toBe(false);
    expect(isQuotaExceeded(new Error('boom'))).toBe(false);
    expect(isQuotaExceeded('QuotaExceededError')).toBe(false);
    expect(isQuotaExceeded(null)).toBe(false);
    expect(isQuotaExceeded(undefined)).toBe(false);
    expect(isQuotaExceeded(22)).toBe(false);
  });

  it('is false when code 22 rides on an AbortError', () => {
    expect(isQuotaExceeded(domError('AbortError', 'x', 22))).toBe(false);
  });
});

describe('notifyQuotaExceeded', () => {
  it('raises the storage-full error toast once per session', () => {
    const quota = domError('QuotaExceededError', 'full');
    expect(notifyQuotaExceeded(quota)).toBe(true);
    expect(notifyQuotaExceeded(quota)).toBe(true);
    const toasts = useUiStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ message: QUOTA_MESSAGE, tone: 'error' });
    expect(QUOTA_MESSAGE).toContain('Settings → Data');
    expect(QUOTA_MESSAGE.toLowerCase()).not.toContain('lost');
  });

  it('returns false and toasts nothing for a non-quota error', () => {
    expect(notifyQuotaExceeded(new Error('boom'))).toBe(false);
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('attaches a caller-supplied action (Settings export, #49) to the quota toast', () => {
    const onAction = vi.fn();
    expect(
      notifyQuotaExceeded(domError('QuotaExceededError', 'full'), {
        label: 'Export JSON',
        onAction,
      }),
    ).toBe(true);
    const [toast] = useUiStore.getState().toasts;
    expect(toast).toMatchObject({
      message: QUOTA_MESSAGE,
      tone: 'error',
      actionLabel: 'Export JSON',
    });
    expect(toast.onAction).toBe(onAction);
    void toast.onAction?.();
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('uses the long actionable duration when an action is attached', () => {
    notifyQuotaExceeded(domError('QuotaExceededError', 'full'), {
      label: 'Export JSON',
      onAction: () => {},
    });
    expect(useUiStore.getState().toasts[0].duration).toBe(10_000);
  });
});
