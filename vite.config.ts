import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { MANIFEST_ICONS, MANIFEST_SCREENSHOTS, MANIFEST_SHORTCUTS } from './src/pwa/manifestMeta';

export default defineConfig({
  base: '/eisenmatrix-calendar/',
  server: {
    port: 3000,
  },
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src/pwa',
      filename: 'sw.ts',
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'maskable.svg'],
      manifest: {
        name: 'EisenMatrix Calendar',
        short_name: 'EisenMatrix',
        description:
          'A personal operating system: goals, habits, tasks, bills, groceries and reminders.',
        theme_color: '#4f46e5',
        background_color: '#0b1120',
        display: 'standalone',
        start_url: '/eisenmatrix-calendar/',
        scope: '/eisenmatrix-calendar/',
        icons: MANIFEST_ICONS,
        screenshots: MANIFEST_SCREENSHOTS,
        shortcuts: MANIFEST_SHORTCUTS,
      },
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        // Screenshots are fetched on demand by the install UI; precaching them
        // would bloat every first install for UI the browser only shows rarely.
        globIgnores: ['**/screenshots/**'],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          dexie: ['dexie', 'dexie-react-hooks'],
          dnd: ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'],
          dates: ['date-fns'],
          state: ['zustand'],
        },
      },
    },
  },
});
