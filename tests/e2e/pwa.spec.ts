import { expect, test } from '@playwright/test';

const BASE_PATH = process.env.BASE_PATH ?? '/pitch-trainer/';

test('service worker registers under the Pages base path and the app works offline', async ({ page, context, browserName }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'Train your ear and your voice' })).toBeVisible();
  const hasSW = await page.evaluate(() => 'serviceWorker' in navigator);
  test.skip(!hasSW && !process.env.CI, `${browserName} build has no service workers here`);

  // Registered with the Pages scope; precache finished → offline-ready toast.
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(new URL(scope).pathname).toBe(BASE_PATH);
  await expect(page.getByTestId('sw-toast')).toContainText('Ready to work offline', { timeout: 30_000 });

  // Workbox (the single cache owner) holds the worklet and all 13 samples.
  const cached = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      for (const req of await (await caches.open(name)).keys()) urls.push(new URL(req.url).pathname);
    }
    return urls;
  });
  expect(cached.filter((u) => u.includes('/samples/piano/') && u.endsWith('.mp3'))).toHaveLength(13);
  expect(cached.some((u) => u.includes('/assets/pitchWorklet-'))).toBe(true);
  expect(cached.some((u) => u.endsWith('/debug/index.html'))).toBe(true);

  // The first visit is not controlled (no clients.claim with prompt updates); a reload is.
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  // Fully offline: reload, open a mode, load the piano from the precache.
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Train your ear and your voice' })).toBeVisible();
  await page.goto('./#/ear/chords');
  await expect(page.getByRole('heading', { name: 'Ear Training: Chord Quality' })).toBeVisible();
  const hasWebAudio = await page.evaluate(() => typeof AudioContext === 'function');
  if (hasWebAudio || process.env.CI) {
    await page.getByRole('button', { name: '▶ Start' }).click();
    await expect(page.getByRole('button', { name: '↻ Replay' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Could not play audio/)).toHaveCount(0);
  }
  await page.goto('./debug/');
  await expect(page.getByRole('heading', { name: 'Debug Capture' })).toBeVisible();
  await context.setOffline(false);
  expect(errors).toEqual([]);
});
