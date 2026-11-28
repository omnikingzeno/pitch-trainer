import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * GitHub Pages serves the app from `/<repo-name>/`. CI sets BASE_PATH from the
 * repository name; local builds default to `/pitch-trainer/` so `vite preview`
 * and the Playwright smoke test exercise the same base-path logic as Pages.
 */
const PAGES_BASE = process.env.BASE_PATH ?? '/pitch-trainer/';

export default defineConfig(({ command, isPreview }) => ({
  // Dev server at '/', production build and `vite preview` at the Pages base.
  base: command === 'build' || isPreview ? PAGES_BASE : '/',
  plugins: [
    react(),
    VitePWA({
      // An update waits until the user accepts it, then every tab reloads onto
      // the new service worker together, so an old cached worklet never runs
      // with a new main bundle (or the reverse).
      registerType: 'prompt',
      injectRegister: false,
      includeManifestIcons: false, // already matched by globPatterns
      manifest: {
        name: 'Pitch Trainer',
        short_name: 'Pitch Trainer',
        description: 'Open-source ear and pitch trainer that runs entirely in your browser, offline.',
        theme_color: '#2856d9',
        background_color: '#f6f5f2',
        display: 'standalone',
        start_url: '.',
        scope: '.',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Workbox is the only cache owner: app bundle, bundled AudioWorklet,
        // both pages, icons and the 13 vendored piano samples (smplr's own
        // CacheStorage is off).
        globPatterns: ['**/*.{html,js,css,svg,png,mp3}'],
        // Hash routing: only the two HTML entry points are ever navigated to,
        // and both are precached.
        navigateFallback: null,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  // AudioWorklets must be bundled as ES modules via `?worker&url`.
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    rolldownOptions: {
      input: {
        main: `${root}index.html`,
        debug: `${root}debug/index.html`,
      },
    },
  },
}));
