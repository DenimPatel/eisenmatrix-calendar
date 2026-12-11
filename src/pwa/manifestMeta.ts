import type { ManifestOptions } from 'vite-plugin-pwa';

/**
 * Single source for the PWA install metadata (#59). `vite.config.ts` feeds
 * this into `VitePWA({ manifest })`; `src/pwa/newTaskShortcut.ts` consumes
 * the `?new=1` contract the "New task" shortcut URL relies on, and
 * `src/pwa/manifestMeta.test.ts` pins the declared sizes against the real
 * PNG files on disk. Keep the screenshot declarations in lockstep with
 * `public/screenshots/*.png` (IHDR dimensions are checked by that test).
 */
export const MANIFEST_ICONS: ManifestOptions['icons'] = [
  { src: 'pwa-192.svg', sizes: '192x192', type: 'image/svg+xml', purpose: 'any' },
  { src: 'pwa-512.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any' },
  { src: 'pwa-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: 'pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: 'maskable.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'maskable' },
];

/** Captured from the preview build with sample data (`?demo=1`); see manifestMeta.test.ts. */
export const MANIFEST_SCREENSHOTS: ManifestOptions['screenshots'] = [
  {
    src: 'screenshots/today.png',
    sizes: '1080x1920',
    type: 'image/png',
    form_factor: 'narrow',
    label: 'Today: agenda, habits and bills at a glance',
  },
  {
    src: 'screenshots/matrix.png',
    sizes: '1920x1080',
    type: 'image/png',
    form_factor: 'wide',
    label: 'Eisenhower Matrix with drag-and-drop prioritisation',
  },
];

export const MANIFEST_SHORTCUTS: ManifestOptions['shortcuts'] = [
  {
    name: 'New task',
    short_name: 'New',
    url: '/eisenmatrix-calendar/#/today?new=1',
    icons: [{ src: 'pwa-192.png', sizes: '192x192', type: 'image/png' }],
  },
  {
    name: 'Today',
    short_name: 'Today',
    url: '/eisenmatrix-calendar/#/today',
    icons: [{ src: 'pwa-192.png', sizes: '192x192', type: 'image/png' }],
  },
];
