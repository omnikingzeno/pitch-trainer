import { expect, test, type Request } from '@playwright/test';
// Brings the `window.__pitchTrainerSmoke` global declaration into scope.
import type {} from '../../src/debugMain';

const BASE_PATH = process.env.BASE_PATH ?? '/pitch-trainer/';
const WORKLET_PREFIX = `${BASE_PATH}assets/pitchWorklet-`;

function trackRequests(page: import('@playwright/test').Page) {
  const requests: Request[] = [];
  page.on('request', (r) => requests.push(r));
  return requests;
}

test('landing page loads under the Pages base path and links to Debug Capture', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'Train your ear and your voice' })).toBeVisible();
  await page.getByRole('link', { name: 'Open Debug Capture' }).click();
  await expect(page.getByRole('heading', { name: 'Debug Capture' })).toBeVisible();
  expect(new URL(page.url()).pathname).toMatch(/\/debug\/$/);
});

const MODES = [
  { mode: 'live', browsers: ['chromium'] },
  { mode: 'offline', browsers: ['chromium', 'webkit'] },
] as const;

for (const { mode, browsers } of MODES) {
  test(`bundled AudioWorklet (${mode}) executes and reports 440 Hz within ±2 cents`, async ({ page, browserName }) => {
    test.skip(!(browsers as readonly string[]).includes(browserName), `${mode} mode runs on ${browsers.join(', ')}`);
    const requests = trackRequests(page);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto('./debug/');
    await expect(page.getByRole('heading', { name: 'Debug Capture' })).toBeVisible();
    await page.waitForFunction(() => typeof window.__pitchTrainerSmoke === 'function');

    // Playwright's Windows WebKit build ships without Web Audio; the Linux build
    // used in CI has it, so a missing API only skips the test on local machines.
    const hasWebAudio = await page.evaluate(() => typeof AudioWorkletNode === 'function');
    test.skip(!hasWebAudio && !process.env.CI, `${browserName} build has no Web Audio on this OS`);

    // Live mode needs a running audio clock (Chromium with the autoplay flag);
    // headless WebKit's live clock may not advance, so it runs the identical
    // graph in an OfflineAudioContext.
    const result = await page.evaluate((m) => window.__pitchTrainerSmoke!(m, 1.5), mode);
    const detail = JSON.stringify(result);

    expect(result.ready, detail).toBe(true);
    expect(result.frameCount, detail).toBeGreaterThan(20);
    expect(Math.abs(result.centsError), detail).toBeLessThanOrEqual(2);
    expect(result.workletUrl.startsWith(WORKLET_PREFIX) && result.workletUrl.endsWith('.js'), detail).toBe(true);

    const paths = requests.map((r) => new URL(r.url()).pathname);
    expect(paths.filter((u) => /\.tsx?$/.test(u))).toEqual([]);
    expect(errors).toEqual([]);
  });
}
