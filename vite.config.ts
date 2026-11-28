import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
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
  plugins: [react()],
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
