export const STORAGE_PERSISTENCE_KEY = 'storagePersistence';

export interface StoragePersistenceState {
  persisted: boolean;
  dismissed: boolean;
}

export const DEFAULT_STORAGE_PERSISTENCE_STATE: StoragePersistenceState = {
  persisted: true,
  dismissed: false,
};

export interface StorageSettingsStore {
  get: <T>(key: string, fallback: T) => Promise<T>;
  set: (key: string, value: unknown) => Promise<void>;
}

type StorageLike =
  | Pick<StorageManager, 'persisted' | 'persist'>
  | { persisted?: unknown; persist?: unknown }
  | null
  | undefined;

let cachedRequest: Promise<boolean> | null = null;

/** Clears the once-per-boot memo; tests use it to isolate each mocked Storage API. */
export function resetPersistentStorageRequest(): void {
  cachedRequest = null;
}

function ambientStorage(): StorageLike {
  if (typeof navigator === 'undefined') return undefined;
  return navigator.storage;
}

/** Checks `persisted()` first, asks via `persist()` only when needed, once per boot. */
export function requestPersistentStorage(storage?: StorageLike): Promise<boolean> {
  if (cachedRequest) return cachedRequest;
  cachedRequest = (async () => {
    const api = storage === undefined ? ambientStorage() : storage;
    if (!api || typeof api.persisted !== 'function' || typeof api.persist !== 'function') {
      return false;
    }
    try {
      const persisted = api as Pick<StorageManager, 'persisted' | 'persist'>;
      if (await persisted.persisted()) return true;
      return await persisted.persist();
    } catch {
      return false;
    }
  })();
  return cachedRequest;
}

/** Requests once and records the outcome (keeping any dismissal) for the Settings warning. */
export async function ensurePersistentStorage(
  settings?: StorageSettingsStore,
  storage?: StorageLike,
): Promise<boolean> {
  const persisted = await requestPersistentStorage(storage);
  if (!settings) return persisted;
  try {
    const existing = await settings.get<Partial<StoragePersistenceState>>(
      STORAGE_PERSISTENCE_KEY,
      {},
    );
    await settings.set(STORAGE_PERSISTENCE_KEY, {
      persisted,
      dismissed: existing.dismissed ?? false,
    } satisfies StoragePersistenceState);
  } catch {
    // The boot database failure is already reported by the caller.
  }
  return persisted;
}
