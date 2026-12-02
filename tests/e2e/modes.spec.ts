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

    // The pitch-history canvas draws the trail in the accent colour (#2856d9).
    await expect
      .poll(() =>
        page.getByTestId('pitch-trail').evaluate((c: HTMLCanvasElement) => {
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 40) < 30 && Math.abs(d[i + 1] - 86) < 30 && Math.abs(d[i + 2] - 217) < 30 && d[i + 3] > 200) n++;
          return n;
        }),
      )
      .toBeGreaterThan(200);

    // Raise the target a semitone: the same voice is now ~100¢ flat.
    await page.getByRole('button', { name: 'Raise target by a semitone' }).click();
    await expect(page.getByTestId('target-note')).toHaveText('A♯3');
    await expect(meter).toHaveAttribute('data-status', 'flat', { timeout: 10_000 });
    await expect(page.locator('.meter-label')).toHaveText('Higher');
    await expect(page.locator('.meter-symbol')).toHaveText('▲');

    await page.getByRole('button', { name: 'Stop microphone' }).click();
    await expect(page.getByRole('button', { name: '🎤 Start singing' })).toBeVisible();

    // The personal best (Standard tolerance) was saved and survives a reload.
    const best = Number((await page.getByTestId('personal-best').textContent())!.replace(' s', ''));
    expect(best).toBeGreaterThanOrEqual(1.5);
    await page.reload();
    await expect(page.getByTestId('personal-best')).toHaveText(`${best.toFixed(1)} s`);
    await page.goto(new URL('#/', baseURL).href);
    await expect(page.getByTestId('progress-summary')).toContainText(`${best.toFixed(1)} s`);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

async function answerOneQuestion(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '▶ Start' }).click();
  await expect(page.getByRole('button', { name: '↻ Replay' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('group', { name: 'Your answer' }).getByRole('button').first().click();
  await expect(page.getByRole('status').filter({ hasText: /Correct|Not quite/ })).toBeVisible();
  await expect(page.getByTestId('quiz-score')).toHaveText(/^[01] \/ 1 correct$/);
}

test('Note in Key: cadence, scale-degree answers, saved accuracy and settings', async ({ page, browserName }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/ear/key');
  await expect(page.getByRole('heading', { name: 'Ear Training: Note in Key' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Note in Key' })).toHaveAttribute('aria-current', 'page');
  const hasWebAudio = await page.evaluate(() => typeof AudioContext === 'function');
  test.skip(!hasWebAudio && !process.env.CI, `${browserName} build has no Web Audio on this OS`);

  // Default degrees: 1 · 3 · 5.
  await page.getByLabel('Key').selectOption({ label: 'D major' });
  await answerOneQuestion(page);
  await expect(page.getByTestId('active-key')).toHaveText('Key: D major');
  const answers = page.getByRole('group', { name: 'Your answer' }).getByRole('button');
  await expect(answers).toHaveCount(3);
  await expect(answers.first()).toContainText('Do');
  await expect(page.getByRole('status').filter({ hasText: /Correct|Not quite/ })).toContainText('in D major');

  // Accuracy and the chosen key are saved on this device.
  await page.reload();
  await expect(page.getByLabel('Key')).toHaveValue('2');
  await expect(page.getByTestId('saved-stats')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Chord Quality: answers, saved settings, home progress summary and reset', async ({ page, browserName }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/ear/chords');
  await expect(page.getByRole('heading', { name: 'Ear Training: Chord Quality' })).toBeVisible();
  const hasWebAudio = await page.evaluate(() => typeof AudioContext === 'function');
  test.skip(!hasWebAudio && !process.env.CI, `${browserName} build has no Web Audio on this OS`);

  await page.getByLabel('Diminished', { exact: true }).check();
  await page.getByLabel(/Include inversions/).check();
  await page.getByLabel('Playback').selectOption('arpeggio');
  await answerOneQuestion(page);
  await expect(page.getByRole('group', { name: 'Your answer' }).getByRole('button')).toHaveCount(3);

  await page.goto('./#/');
  const summary = page.getByTestId('progress-summary');
  await expect(summary).toContainText('Chords');
  await expect(summary).toContainText('/ 1)');
  await page.goto('./#/ear/chords');
  await expect(page.getByLabel(/Include inversions/)).toBeChecked();
  await expect(page.getByLabel('Playback')).toHaveValue('arpeggio');

  // Reset clears answers but keeps settings.
  await page.goto('./#/');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Reset progress' }).click();
  await expect(page.getByText(/Nothing yet/)).toBeVisible();
  await page.goto('./#/ear/chords');
  await expect(page.getByLabel('Playback')).toHaveValue('arpeggio');
  expect(errors).toEqual([]);
});
