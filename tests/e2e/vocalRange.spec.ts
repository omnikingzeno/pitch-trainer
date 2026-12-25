import { expect, test } from '@playwright/test';
import { fakeMelody, launchWithFakeMic } from './fakeMic';

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

test('Vocal Range finds the range of a fake singer and hands it to Hold the Note', async ({ browserName, baseURL }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Fake audio capture is a Chromium feature');
  // A3 G3 F3, then B3 C4 F4, looping.
  const browser = await launchWithFakeMic(testInfo.outputPath('fake-melody.wav'), fakeMelody([57, 55, 53, 59, 60, 65].map(hz)));
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(new URL('#/', baseURL).href);
    await page.getByRole('link', { name: /Find your range/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Vocal Range' })).toBeVisible();
    await expect(page.getByTestId('range-step')).toHaveText('Sing any comfortable note');

    await page.getByRole('button', { name: '🎤 Start singing' }).click();
    await expect(page.getByTestId('range-step')).toHaveText('Now go down', { timeout: 15_000 });
    // One full loop of the melody: every note, and nothing outside it.
    await expect(page.getByTestId('range-so-far')).toContainText('F3 – F4', { timeout: 25_000 });
    await expect(page.locator('.range-key.held')).toHaveCount(6, { timeout: 15_000 });
    await page.getByRole('button', { name: 'F3 is my lowest' }).click();
    await expect(page.getByTestId('range-step')).toHaveText('Now go up');
    await page.getByRole('button', { name: 'F4 is my highest' }).click();

    await expect(page.getByTestId('range-result')).toHaveText('F3 – F4');
    await expect(page.getByRole('heading', { name: 'Your vocal range' })).toBeFocused();
    await expect(page.getByText('1 octave', { exact: true })).toBeVisible();
    await expect(page.getByTestId('range-voice-type')).toHaveText('tenor or baritone');
    await page.getByLabel(/Where does your voice change/).selectOption({ label: 'Around C4' });
    await expect(page.getByTestId('range-history').getByRole('row').nth(1)).toContainText('C4');

    // Hold the Note now uses the measured range.
    await page.getByRole('link', { name: 'Practise in my range' }).click();
    await expect(page.getByLabel(/Voice type/)).toHaveValue('mine');
    await expect(page.getByLabel(/Voice type/).locator('option:checked')).toHaveText('My range (F3–F4)');
    for (let i = 0; i < 12; i++) {
      await page.getByRole('button', { name: 'New note' }).click();
      // Off the extremes: G3 to C♯4.
      await expect(page.getByTestId('target-note')).toHaveText(/^(G3|G♯3|A3|A♯3|B3|C4|C♯4)$/);
    }

    // Saved: the home page and the result list show it after a reload.
    await page.goto(new URL('#/', baseURL).href);
    await page.reload();
    await expect(page.getByTestId('progress-summary')).toContainText('F3–F4');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Vocal Range lists saved results, deletes them, and Hold the Note falls back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/range');
  await expect(page.getByTestId('range-history')).toHaveCount(0);
  await page.evaluate(() =>
    localStorage.setItem(
      'pitch-trainer:progress',
      JSON.stringify({
        version: 1,
        vocalRanges: [
          { at: '2026-12-01T10:00:00.000Z', low: 45, high: 62, breakMidi: null },
          { at: '2026-12-20T10:00:00.000Z', low: 43, high: 64, breakMidi: 60 },
        ],
        settings: { hold: { voiceType: 'mine' } },
      }),
    ),
  );
  await page.reload();
  const rows = page.getByTestId('range-history').getByRole('row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText('G2 – E4'); // newest first
  await expect(rows.nth(2)).toContainText('A2 – D4');

  page.on('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: /Delete the result G2 – E4/ }).click();
  await expect(rows).toHaveCount(2);
  await page.goto('./#/hold');
  await expect(page.getByLabel(/Voice type/).locator('option:checked')).toHaveText('My range (A2–D4)');

  await page.goto('./#/range');
  await page.getByRole('button', { name: /Delete the result A2 – D4/ }).click();
  await expect(page.getByTestId('range-history')).toHaveCount(0);
  await page.goto('./#/hold');
  await expect(page.getByLabel(/Voice type/)).toHaveValue('baritone');
  expect(errors).toEqual([]);
});
