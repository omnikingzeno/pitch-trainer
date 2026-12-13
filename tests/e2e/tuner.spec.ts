import { expect, test } from '@playwright/test';
import { launchWithFakeMic } from './fakeMic';

test('Tuner page opens from the home page and remembers the instrument', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await page.getByRole('link', { name: /Tuner/ }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tuner' })).toBeVisible();
  await expect(page.getByTestId('tuner-note')).toHaveText('–');
  await expect(page.locator('.meter-label')).toHaveText('Play a note');
  // Chromatic: no string buttons.
  await expect(page.getByRole('group', { name: 'Strings' })).toHaveCount(0);

  await page.getByLabel('Instrument').selectOption('guitar');
  const strings = page.getByRole('group', { name: 'Strings' }).getByRole('button');
  await expect(strings).toHaveText(['Auto', 'E2', 'A2', 'D3', 'G3', 'B3', 'E4']);
  await page.reload();
  await expect(page.getByLabel('Instrument')).toHaveValue('guitar');
  expect(errors).toEqual([]);
});

test('Tuner reads a fake A3 and follows instrument strings', async ({ browserName, baseURL }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Fake audio capture is a Chromium feature');
  const browser = await launchWithFakeMic(testInfo.outputPath('fake-voice.wav'));
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(new URL('#/tuner', baseURL).href);

    await page.getByRole('button', { name: '🎤 Start tuning' }).click();
    await expect(page.getByRole('button', { name: 'Stop microphone' })).toBeVisible();

    // Chromatic: the fake voice is A3 with ±30¢ vibrato around exactly 220 Hz.
    const meter = page.locator('.tuner-meter');
    await expect(meter).toHaveAttribute('data-status', 'in-tune', { timeout: 10_000 });
    await expect(page.getByTestId('tuner-note')).toHaveText('A3');
    await expect(page.locator('.meter-label')).toHaveText('In tune');
    await expect(page.getByTestId('tuner-hz')).toHaveText(/^2(19|20)\.\d Hz$/);

    // Violin strings G3 D4 A4 E5: A3 is nearest G3, 200¢ sharp.
    await page.getByLabel('Instrument').selectOption('violin');
    await expect(page.getByTestId('tuner-note')).toHaveText('G3', { timeout: 5_000 });
    await expect(meter).toHaveAttribute('data-status', 'sharp');
    await expect(page.locator('.meter-label')).toHaveText('Tune down');
    await expect(page.getByTestId('tuner-cents')).toHaveText(/^\+(19[89]|20[0-2])¢$/);
    await expect(page.getByRole('button', { name: /G3 string only/ })).toHaveAttribute('data-current', 'true');

    // Lock the D string: the same A3 is now 500¢ flat of D4.
    await page.getByRole('button', { name: /D4 string only/ }).click();
    await expect(page.getByTestId('tuner-note')).toHaveText('D4', { timeout: 5_000 });
    await expect(meter).toHaveAttribute('data-status', 'flat');
    await expect(page.locator('.meter-label')).toHaveText('Tune up');

    await page.getByRole('button', { name: 'Stop microphone' }).click();
    await expect(page.getByRole('button', { name: '🎤 Start tuning' })).toBeVisible();
    await expect(meter).toHaveAttribute('data-status', 'silent');
    // The last note stays on screen (dimmed).
    await expect(page.getByTestId('tuner-note')).toHaveText('D4');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
