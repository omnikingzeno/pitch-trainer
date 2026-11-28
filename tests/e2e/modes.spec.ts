import { expect, test } from '@playwright/test';
import { launchWithFakeMic } from './fakeMic';

const SAMPLE_FILES = ['C3', 'Ds3', 'Fs3', 'A3', 'C4', 'Ds4', 'Fs4', 'A4', 'C5', 'Ds5', 'Fs5', 'A5', 'C6'];

test('Ear Training loads all 13 self-hosted piano samples and runs a question', async ({ page, browserName }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const sampleResponses = new Map<string, number>();
  page.on('response', (r) => {
    const m = /\/samples\/piano\/(\w+)\.mp3$/.exec(new URL(r.url()).pathname);
    if (m) sampleResponses.set(m[1], r.status());
  });

  await page.goto('./#/ear');
  await expect(page.getByRole('heading', { name: 'Ear Training: Intervals' })).toBeVisible();

  const hasWebAudio = await page.evaluate(() => typeof AudioContext === 'function');
  test.skip(!hasWebAudio && !process.env.CI, `${browserName} build has no Web Audio on this OS`);

  await page.getByRole('button', { name: '▶ Start' }).click();
  await expect(page.getByRole('button', { name: '↻ Replay' })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => sampleResponses.size, { timeout: 15_000 }).toBe(SAMPLE_FILES.length);
  for (const f of SAMPLE_FILES) expect(sampleResponses.get(f), f).toBe(200);

  // Every trimmed sample decodes in this browser and lasts ~2.5 s.
  const durations = await page.evaluate(async (files) => {
    const ctx = new OfflineAudioContext(1, 1, 44100);
    const base = new URL('samples/piano/', document.baseURI.replace(/#.*$/, ''));
    return Promise.all(
      files.map(async (f) => (await ctx.decodeAudioData(await (await fetch(new URL(`${f}.mp3`, base))).arrayBuffer())).duration),
    );
  }, SAMPLE_FILES);
  for (const d of durations) {
    expect(d).toBeGreaterThan(2.3);
    expect(d).toBeLessThan(2.7);
  }

  // Answer: feedback appears and the score updates.
  const answers = page.getByRole('group', { name: 'Your answer' }).getByRole('button');
  await expect(answers).toHaveCount(4);
  await answers.first().click();
  await expect(page.getByRole('status').filter({ hasText: /Correct|Not quite/ })).toBeVisible();
  await expect(page.getByTestId('quiz-score')).toHaveText(/^[01] \/ 1 correct$/);
  await page.getByRole('button', { name: 'Next →' }).click();
  await expect(page.getByRole('button', { name: 'Next →' })).toBeHidden();
  expect(errors).toEqual([]);
});

test('Hold the Note scores a fake A3 voice as in tune and runs the hold timer', async ({ browserName, baseURL }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Fake audio capture is a Chromium feature');
  test.setTimeout(60_000);
  const browser = await launchWithFakeMic(testInfo.outputPath('fake-voice.wav'));
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(new URL('#/hold', baseURL).href);
    await expect(page.getByTestId('target-note')).toHaveText('A3');

    await page.getByRole('button', { name: '🎤 Start singing' }).click();
    await expect(page.getByRole('button', { name: 'Stop microphone' })).toBeVisible();

    const meter = page.locator('.meter');
    await expect(meter).toHaveAttribute('data-status', 'in-tune', { timeout: 10_000 });
    await expect(page.locator('.meter-label')).toHaveText('In tune');
    await expect(page.locator('.meter-symbol')).toHaveText('●');
    await expect(page.locator('.meter-sung strong')).toHaveText('A3');
    await expect
      .poll(async () => Number(await page.getByTestId('hold-seconds').textContent()), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1.5);

    // Raise the target a semitone: the same voice is now ~100¢ flat.
    await page.getByRole('button', { name: 'Raise target by a semitone' }).click();
    await expect(page.getByTestId('target-note')).toHaveText('A#3');
    await expect(meter).toHaveAttribute('data-status', 'flat', { timeout: 10_000 });
    await expect(page.locator('.meter-label')).toHaveText('Higher');
    await expect(page.locator('.meter-symbol')).toHaveText('▲');

    await page.getByRole('button', { name: 'Stop microphone' }).click();
    await expect(page.getByRole('button', { name: '🎤 Start singing' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
