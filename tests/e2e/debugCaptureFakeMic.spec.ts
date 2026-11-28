import { chromium, expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import type { CaptureMetadata } from '../../src/audio/debugCapture';

/**
 * End-to-end Debug Capture test with a fake microphone: Chromium plays a
 * generated WAV through getUserMedia, so the real mic → worklet → readout →
 * capture → download path runs without a human singing.
 */

const SR = 48000;
const TARGET_HZ = 220; // A3

/** 1 s silence, then a sung-like A3: 5 harmonics, ±30-cent 5.5 Hz vibrato. */
function fakeVoice(seconds = 4): Int16Array {
  const n = SR * seconds;
  const out = new Int16Array(n);
  const amps = [0.5, 0.3, 0.2, 0.12, 0.08];
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if (t < 1) continue;
    const cents = 30 * Math.sin(2 * Math.PI * 5.5 * (t - 1));
    phase += (2 * Math.PI * TARGET_HZ * 2 ** (cents / 1200)) / SR;
    const fade = Math.min(1, (t - 1) / 0.05);
    let s = 0;
    for (let k = 0; k < amps.length; k++) s += amps[k] * Math.sin((k + 1) * phase);
    out[i] = Math.round(s * 0.45 * fade * 32767);
  }
  return out;
}

function wavPcm16(samples: Int16Array, sampleRate: number): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  return buf;
}

test('Debug Capture records a fake microphone end to end', async ({ browserName, baseURL }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Fake audio capture is a Chromium feature');
  test.setTimeout(90_000);

  const voicePath = testInfo.outputPath('fake-voice.wav');
  await writeFile(voicePath, wavPcm16(fakeVoice(), SR));

  const browser = await chromium.launch({
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${voicePath}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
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
