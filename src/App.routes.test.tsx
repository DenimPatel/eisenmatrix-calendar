// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import App from '@/App';
import { settingsRepo } from '@/db/repository';
import { DEFAULT_SETTINGS } from '@/types';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }

  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    },
  });

  Object.defineProperty(globalThis, 'Notification', {
    configurable: true,
    value: { permission: 'granted' },
  });
});

afterEach(() => {
  document.body.innerHTML = '';
});

async function mountApp(hash: string) {
  window.location.hash = hash;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<App />);
  });
  return {
    host,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
}

async function waitForText(host: HTMLElement, text: string, timeout = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (host.textContent?.includes(text)) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Timed out waiting for "${text}"`);
}

async function waitForH1(host: HTMLElement, text: string, timeout = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (host.querySelector('h1')?.textContent?.trim() === text) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Timed out waiting for h1 "${text}"`);
}

describe('App route splitting', () => {
  it('renders the eager Today view without waiting on a chunk', async () => {
    const mounted = await mountApp('#/today');
    // Today is statically imported, so its heading is present after the first act pass.
    expect(mounted.host.textContent).toContain('Today');
    await mounted.unmount();
  });

  it('loads a lazily-split route and renders its view', async () => {
    const mounted = await mountApp('#/matrix');
    await waitForText(mounted.host, 'Eisenhower Matrix');
    expect(mounted.host.textContent).toContain('Eisenhower Matrix');
    await mounted.unmount();
  });
});

describe('App default view redirect', () => {
  afterEach(async () => {
    await settingsRepo.remove('app');
  });

  async function seed(defaultView: string): Promise<void> {
    // A previous mount's fire-and-forget boot migrations can still be writing
    // the `app` row; flush macrotasks so their writes land before this seed.
    for (let turn = 0; turn < 30; turn++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, defaultView });
  }

  it('redirects root to the stored default view', async () => {
    await seed('calendar');
    const mounted = await mountApp('#/');
    await waitForH1(mounted.host, 'Calendar');
    expect(window.location.hash).toBe('#/calendar');
    await mounted.unmount();
  });

  it('falls back to Today for an unknown stored view', async () => {
    await seed('bogus-legacy');
    const mounted = await mountApp('#/');
    await waitForH1(mounted.host, 'Today');
    expect(window.location.hash).toBe('#/today');
    await mounted.unmount();
  });

  it('does not redirect a deep link to the stored default view', async () => {
    await seed('today');
    const mounted = await mountApp('#/calendar');
    await waitForH1(mounted.host, 'Calendar');
    expect(window.location.hash).toBe('#/calendar');
    await mounted.unmount();
  });
});
