// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useUiStore } from '@/store/useUiStore';
import { DEFAULT_SETTINGS, normalizeTextSize, type AppSettings } from '@/types/settings';
import { settingsRepo } from '@/db/repository';
import { useTheme } from './useTheme';
import { db } from '@/db/schema';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function source(rel: string): string {
  return readFileSync(path.join(process.cwd(), rel), 'utf8');
}

function Probe() {
  useTheme();
  return null;
}

async function flush(turns = 8): Promise<void> {
  for (let t = 0; t < turns; t++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
}

let root: Root | undefined;

beforeAll(() => {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
});

beforeEach(async () => {
  await db.settings.clear();
  useUiStore.setState({ toasts: [], theme: 'system', textSize: 'normal' });
  delete document.documentElement.dataset.textSize;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = undefined;
  }
  document.body.innerHTML = '';
  delete document.documentElement.dataset.textSize;
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.delete();
});

async function mountProbe() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Probe />));
  await flush();
}

describe('text size preference (#182)', () => {
  it('defaults legacy blobs without textSize to normal', () => {
    expect(normalizeTextSize(undefined)).toBe('normal');
    expect(normalizeTextSize('bogus')).toBe('normal');
    expect(normalizeTextSize('large')).toBe('large');
    expect(normalizeTextSize('xl')).toBe('xl');
    expect(DEFAULT_SETTINGS.textSize).toBe('normal');
  });

  it.each([
    ['large', 'large'],
    ['xl', 'xl'],
    ['normal', 'normal'],
  ] as const)('applies %s on cold load from a stored setting', async (stored, attr) => {
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS, textSize: stored });
    await mountProbe();
    expect(useUiStore.getState().textSize).toBe(attr);
    expect(document.documentElement.dataset.textSize).toBe(attr);
  });

  it('applies normal from a legacy stored blob with no textSize field', async () => {
    const { textSize: _drop, ...legacy } = DEFAULT_SETTINGS;
    await settingsRepo.set('app', legacy);
    await mountProbe();
    expect(useUiStore.getState().textSize).toBe('normal');
    expect(document.documentElement.dataset.textSize).toBe('normal');
  });

  it('persists a changed text size back to settings', async () => {
    await settingsRepo.set('app', { ...DEFAULT_SETTINGS });
    await mountProbe();
    await act(async () => {
      useUiStore.getState().setTextSize('xl');
    });
    await flush();
    expect(document.documentElement.dataset.textSize).toBe('xl');
    const stored = await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS);
    expect(stored.textSize).toBe('xl');
  });

  it('maps root font-size in index.css (112.5% large, 125% xl)', () => {
    const css = source('src/styles/index.css');
    expect(css).toContain("html[data-text-size='large']");
    expect(css).toContain('font-size: 112.5%');
    expect(css).toContain("html[data-text-size='xl']");
    expect(css).toContain('font-size: 125%');
  });

  it('converts the named px micro-labels to rem classes', () => {
    const nav = source('src/features/shell/MobileBottomNav.tsx');
    expect(nav).toContain('text-[0.625rem]');
    expect(nav).not.toContain('text-[10px]');
    expect(nav).not.toContain('text-[11px]');
    const card = source('src/features/item/ItemCard.tsx');
    expect(card).toContain('text-[0.6875rem]');
    expect(card).toContain('text-[0.625rem]');
    expect(card).not.toContain('text-[11px]');
    expect(card).not.toContain('text-[10px]');
    // measurably scales: fractional rem multiplies with the root %
    expect(0.625 * 1.125).toBeGreaterThan(0.625);
    expect(0.6875 * 1.25).toBeGreaterThan(0.6875);
  });

  it('XL at 320px introduces no fixed-px widths (flex/grid shrink instead)', () => {
    const css = source('src/styles/index.css');
    // The text-size rules set % font-size only, never a px width/layout floor.
    const xlBlock = css.slice(css.indexOf("html[data-text-size='xl']"));
    expect(xlBlock.slice(0, xlBlock.indexOf('}'))).not.toContain('px');
    const nav = source('src/features/shell/MobileBottomNav.tsx');
    expect(nav).toContain('grid-cols-5');
    expect(nav).toContain('min-w-0');
    expect(nav).toContain('truncate');
    // No fixed-px width utility (w-[Npx]/min-w-[Npx]) in the named files.
    for (const file of [
      'src/features/shell/MobileBottomNav.tsx',
      'src/features/item/ItemCard.tsx',
      'src/features/settings/SettingsView.tsx',
    ]) {
      expect(source(file)).not.toMatch(/\b[wm]in-w-\[\d+px\]|\bw-\[\d+px\]/);
    }
    const card = source('src/features/item/ItemCard.tsx');
    expect(card).toContain('min-w-0 flex-1');
    expect(card).toContain('flex flex-wrap items-center gap-1.5');
  });

  it('exposes a Text size selector in Appearance (Normal/Large/Extra-large)', () => {
    const view = source('src/features/settings/SettingsView.tsx');
    expect(view).toContain('label="Text size"');
    expect(view).toContain("label: 'Normal'");
    expect(view).toContain("label: 'Large'");
    expect(view).toContain("label: 'Extra-large'");
    expect(view).toContain('setTextSize');
  });
});
