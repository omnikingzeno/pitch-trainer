import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { CaptureMetadata } from '../../src/audio/debugCapture';
import { TARGET_HZ, launchWithFakeMic } from './fakeMic';

/**
 * End-to-end Debug Capture test with a fake microphone: Chromium plays a
 * generated WAV through getUserMedia, so the real mic → worklet → readout →
 * capture → download path runs without a human singing.
 */

test('Debug Capture records a fake microphone end to end', async ({ browserName, baseURL }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Fake audio capture is a Chromium feature');
  test.setTimeout(90_000);

  const browser = await launchWithFakeMic(testInfo.outputPath('fake-voice.wav'));
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(new URL('debug/', baseURL).href);
    await page.getByRole('button', { name: 'Start microphone' }).click();

    // Environment table: live sample rate and honest processing-flag readout.
    await expect(page.getByRole('button', { name: 'Stop microphone' })).toBeVisible();
    const env = page.locator('.env');
    await expect(env).toContainText(/Sample rate\s*\d{5} Hz/);
    for (const flag of ['Echo cancellation', 'Noise suppression', 'Auto gain']) {
      await expect(env.locator('.stat', { hasText: flag }).locator('dd')).toHaveText(/disabled|unknown/);
    }

    // Live readout: the fake voice should gate on and read A3.
    await expect(page.locator('.note-name')).toHaveText('A3', { timeout: 10_000 });
    await expect(page.locator('.stat', { hasText: 'Gate' }).first().locator('dd')).toHaveText('voiced');
    await expect(page.locator('.stat', { hasText: 'Clipping' }).locator('dd')).toHaveText('ok');

    // Record 5 s.
    await page.getByRole('button', { name: 'Record 5 s' }).click();
    await expect(page.getByRole('button', { name: 'Download WAV' })).toBeVisible({ timeout: 15_000 });

    // WAV: float32 mono at the context's sample rate, 5 s long.
    const [wavDl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download WAV' }).click()]);
    expect(wavDl.suggestedFilename()).toMatch(/^pitch-trainer-capture_.*\.wav$/);
    const wav = await readFile(await wavDl.path());
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt16LE(20)).toBe(3);
    expect(wav.readUInt16LE(22)).toBe(1);
    const wavRate = wav.readUInt32LE(24);
    const wavSamples = wav.readUInt32LE(54) / 4;
    expect(wavSamples / wavRate).toBeCloseTo(5, 2);

    // JSON without CC0, then with CC0 ticked and device names removed.
    const downloadJson = async () => {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download JSON' }).click()]);
      return JSON.parse(await readFile(await dl.path(), 'utf8')) as CaptureMetadata;
    };
    const meta = await downloadJson();
    expect(meta.license).toBeNull();
    expect(meta.environment.sampleRate).toBe(wavRate);
    expect(meta.capture.durationSec).toBeCloseTo(5, 2);
    expect(meta.capture.clippedSampleCount).toBe(0);
    expect(meta.devices.inputLabels).toBeDefined();
    expect(JSON.stringify(meta.track.settings)).not.toMatch(/deviceId|groupId/);
    expect(meta.dsp.hopSize).toBe(512);

    // Telemetry spans the capture at ~94 frames/s and tracks A3 through vibrato.
    expect(meta.telemetry.length).toBeGreaterThan(400);
    const voiced = meta.telemetry.filter((f) => f.clarity >= 0.9 && f.frequencyHz > 0).map((f) => f.frequencyHz);
    expect(voiced.length).toBeGreaterThan(200);
    voiced.sort((a, b) => a - b);
    const median = voiced[voiced.length >> 1];
    expect(Math.abs(1200 * Math.log2(median / TARGET_HZ))).toBeLessThan(10);
    const octaveErrors = voiced.filter((hz) => Math.abs(1200 * Math.log2(hz / TARGET_HZ)) > 600).length;
    expect(octaveErrors).toBe(0);
    console.log(
      `[fake-mic] rate=${wavRate} frames=${meta.telemetry.length} voiced=${voiced.length} ` +
        `median=${median.toFixed(2)}Hz (${(1200 * Math.log2(median / TARGET_HZ)).toFixed(2)}¢) ` +
        `peak=${meta.capture.rawPeak.toFixed(3)} noiseFloor=${meta.dsp.noiseFloorRms.toExponential(2)} ` +
        `flags=${JSON.stringify(meta.track.processingFlags)}`,
    );

    await page.getByLabel(/Donate this clip as a CC0 test fixture/).check();
    await page.getByLabel('Include device names in the JSON').uncheck();
    const donated = await downloadJson();
    expect(donated.license).toBe('CC0-1.0');
    expect(donated.devices.inputLabels).toBeUndefined();

    // Stopping releases the mic.
    await page.getByRole('button', { name: 'Stop microphone' }).click();
    await expect(page.getByRole('button', { name: 'Start microphone' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
