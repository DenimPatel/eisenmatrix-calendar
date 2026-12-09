import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ensurePersistentStorage,
  requestPersistentStorage,
  resetPersistentStorageRequest,
  type StoragePersistenceState,
  type StorageSettingsStore,
} from './storage';

beforeEach(() => resetPersistentStorageRequest());

function fakeSettings(initial?: StoragePersistenceState): {
  store: StorageSettingsStore;
  value: () => StoragePersistenceState | undefined;
} {
  let stored = initial;
  return {
    store: {
      get: async <T>(_k: string, fb: T): Promise<T> => (stored ?? fb) as T,
      set: async (_k: string, v: unknown) => {
        stored = v as StoragePersistenceState;
      },
    },
    value: () => stored,
  };
}

describe('requestPersistentStorage', () => {
  it('short-circuits when already persisted and never calls persist', async () => {
    const persist = vi.fn(async () => true);
    await expect(requestPersistentStorage({ persisted: async () => true, persist })).resolves.toBe(
      true,
    );
    expect(persist).not.toHaveBeenCalled();
  });

  it('requests persistence only when not already persisted', async () => {
    const persist = vi.fn(async () => true);
    await expect(requestPersistentStorage({ persisted: async () => false, persist })).resolves.toBe(
      true,
    );
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('returns false without throwing when declined, missing, or rejecting', async () => {
    await expect(
      requestPersistentStorage({ persisted: async () => false, persist: async () => false }),
    ).resolves.toBe(false);
    resetPersistentStorageRequest();
    await expect(requestPersistentStorage(null)).resolves.toBe(false);
    resetPersistentStorageRequest();
    const throwing = {
      persisted: async () => {
        throw new Error('blocked');
      },
      persist: vi.fn(async () => true),
    };
    await expect(requestPersistentStorage(throwing)).resolves.toBe(false);
    expect(throwing.persist).not.toHaveBeenCalled();
  });

  it('asks at most once per boot', async () => {
    const persisted = vi.fn(async () => false);
    const persist = vi.fn(async () => true);
    await requestPersistentStorage({ persisted, persist });
    await requestPersistentStorage({ persisted, persist });
    expect(persisted).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
  });
});

describe('ensurePersistentStorage', () => {
  it('records a declined outcome, preserving any earlier dismissal', async () => {
    const declined = fakeSettings();
    await expect(
      ensurePersistentStorage(declined.store, {
        persisted: async () => false,
        persist: async () => false,
      }),
    ).resolves.toBe(false);
    expect(declined.value()).toEqual({ persisted: false, dismissed: false });

    resetPersistentStorageRequest();
    const dismissed = fakeSettings({ persisted: false, dismissed: true });
    await ensurePersistentStorage(dismissed.store, {
      persisted: async () => true,
      persist: async () => false,
    });
    expect(dismissed.value()).toEqual({ persisted: true, dismissed: true });
  });
});
