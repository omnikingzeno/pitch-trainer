import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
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

/**
 * `npm run phone`: serve the production build over HTTPS on the local network
 * (self-signed certificate) so a phone on the same Wi-Fi can use the mic,
 * which browsers only allow on secure origins. Off in every other mode.
 */
export default defineConfig(({ command, isPreview, mode }) => ({
  // Dev server at '/', production build and `vite preview` at the Pages base.
  base: command === 'build' || isPreview ? PAGES_BASE : '/',
  plugins: [
    mode === 'phone' && basicSsl({ name: 'pitch-trainer-local' }),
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
        // CacheStorage is off). The song splitter's 29 MB runtime (.wasm) is
        // left out: it is fetched and cached the first time a song is split.
        globPatterns: ['**/*.{html,js,mjs,css,svg,png,mp3}'],
        // Hash routing: only the two HTML entry points are ever navigated to,
        // and both are precached.
        navigateFallback: null,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  // AudioWorklets must be bundled as ES modules via `?worker&url`.
  worker: { format: 'es' },
  // Both load their own worklet or WebAssembly files, which pre-bundling breaks.
  optimizeDeps: { exclude: ['onnxruntime-web', 'signalsmith-stretch'] },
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
