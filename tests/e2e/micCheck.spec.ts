import { expect, test } from '@playwright/test';
import { launchWithFakeMic } from './fakeMic';

test('Mic check runs all three steps on a fake microphone and saves the result', async ({ browserName, baseURL }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Fake audio capture is a Chromium feature');
  test.setTimeout(60_000);
  const browser = await launchWithFakeMic(testInfo.outputPath('fake-voice.wav'));
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(new URL('#/hold', baseURL).href);
    await page.getByRole('link', { name: 'Mic check' }).first().click();
    await expect(page.getByRole('heading', { name: 'Mic check' })).toBeVisible();

    await page.getByRole('button', { name: '🎤 Start the check' }).click();
    const step = page.getByTestId('check-step');
    for (const id of ['quiet', 'speech', 'sing']) await expect(step).toHaveAttribute('data-step', id, { timeout: 10_000 });
    await expect(step.getByRole('status')).toHaveText('Stop now and stay quiet…', { timeout: 5_000 });

    // The looping fake A3 never stops, so the echo cannot be measured; every
    // other row is measured and graded.
    const results = page.getByTestId('mic-check-results');
    await expect(results).toBeVisible({ timeout: 10_000 });
    const rows = results.locator('.finding');
    await expect(rows).toHaveCount(5);
    for (const label of ['Background noise', 'Microphone bandwidth', 'Voice vs noise', 'Input level', 'Room echo']) {
      await expect(results).toContainText(label);
    }
    // A pure synthetic tone has no sibilance above 9 kHz: reported as band-limited.
    await expect(rows.filter({ hasText: 'Microphone bandwidth' })).toHaveAttribute('data-grade', 'poor');
    await expect(rows.filter({ hasText: 'Input level' })).toHaveAttribute('data-grade', 'good');

    // Saved on this device and summarised on the next visit.
    await page.reload();
    await expect(page.getByTestId('last-check')).toContainText('Last check');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
