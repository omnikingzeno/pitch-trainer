/**
 * Regression tests on real phone recordings donated under CC0 through the
 * Debug Capture page (tests/fixtures/vocals/). Each clip's JSON is the
 * capture's own metadata export; the expectations below were measured when
 * the clip was added and carry a margin, so a change that makes tracking of
 * these real devices worse fails here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeSilence, analyzeSpeech, analyzeSustain } from '../src/audio/calibrator';
import { RangeFinder } from '../src/audio/vocalRange';
import { track, type TrackedRow } from './helpers/voice';
import { readWav } from './helpers/wav';

const DIR = join(__dirname, 'fixtures', 'vocals');

function load(name: string) {
  const meta = JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8'));
  const { samples, sampleRate } = readWav(join(DIR, `${name}.wav`));
  return { meta, samples, sampleRate };
}

describe('android-builtin-mic-c3: Android Chrome, built-in mic, held C3 after room noise', () => {
  const { meta, samples, sampleRate } = load('android-builtin-mic-c3');
  /** C3 in absolute cents (A4 = 0). */
  const C3 = -2100;
  /** Singing starts at ~1.45 s; everything before it is fan/traffic rumble (76 Hz and 29 Hz peaks, ~ −51 dBFS). */
  const NOISE_END_MS = 1400;
  const rows: TrackedRow[] = track(samples, sampleRate, {
    scorer: { targetAbsCents: C3, tolerance: 'standard', octaveAgnostic: false },
  });

  it('is a CC0 donation with the capture metadata intact', () => {
    expect(meta.license).toBe('CC0-1.0');
    expect(sampleRate).toBe(48000);
    expect(samples.length).toBe(5 * 48000);
    expect(meta.track.processingFlags).toEqual({
      echoCancellation: 'disabled',
      noiseSuppression: 'disabled',
      autoGainControl: 'disabled',
    });
  });

  it('shows no note during the low-frequency room noise', () => {
    const noise = rows.filter((r) => r.frame.timestampMs < NOISE_END_MS);
    expect(noise.length).toBeGreaterThan(100);
    expect(noise.filter((r) => r.pitch.active)).toHaveLength(0);
  });

  it('picks up the note promptly and settles on C3 without octave errors', () => {
    const onset = rows.find((r) => r.pitch.active)!;
    expect(onset.frame.timestampMs).toBeGreaterThan(NOISE_END_MS);
    expect(onset.frame.timestampMs).toBeLessThan(1650); // measured 1515 ms

    const settledAt = rows.find((r) => r.pitch.active && !r.pitch.settling)!.frame.timestampMs;
    expect(settledAt).toBeLessThan(2100); // measured 1920 ms

    const sung = rows.filter((r) => r.frame.timestampMs >= settledAt);
    expect(sung.every((r) => r.pitch.active)).toBe(true);
    const err = sung.map((r) => r.pitch.displayAbsCents! - C3);
    const mean = err.reduce((a, b) => a + b, 0) / err.length;
    const sd = Math.sqrt(err.reduce((a, b) => a + (b - mean) ** 2, 0) / err.length);
    expect(Math.abs(mean)).toBeLessThan(15); // measured +7 cents
    expect(sd).toBeLessThan(14); // measured 9.7 cents
    expect(Math.max(...err.map(Math.abs))).toBeLessThan(50); // measured −11 … +27
  });

  it('scores a long in-tune hold', () => {
    expect(rows.at(-1)!.score.bestHoldMs).toBeGreaterThan(1900); // measured 2250 ms
  });

  it('counts exactly one note, C3, in the vocal range finder', () => {
    const finder = new RangeFinder();
    for (const r of rows) finder.update(r.pitch);
    expect(finder.notes).toEqual([48]);
  });

  it('passes the mic check: wideband, good level, usable SNR, no clipping', () => {
    const silence = analyzeSilence(samples.subarray(0, Math.round((NOISE_END_MS / 1000) * sampleRate)), sampleRate);
    expect(silence.noiseDbfs).toBeGreaterThan(-55);
    expect(silence.noiseDbfs).toBeLessThan(-48); // measured −51.6 dBFS

    const speech = analyzeSpeech(samples, sampleRate, silence.noiseRms);
    expect(speech.bandwidth).toBe('wideband');
    expect(speech.highBandDb).toBeGreaterThan(-36); // measured −31.5 dB

    const sustain = analyzeSustain(samples, sampleRate, silence.noiseRms);
    expect(sustain.noteMs).toBeGreaterThan(3300); // measured 3580 ms
    expect(sustain.snrDb).toBeGreaterThan(22); // measured 25.5 dB
    expect(sustain.voiceDbfs).toBeGreaterThan(-30); // measured −26.1 dBFS
    expect(sustain.clipped).toBe(false);
    expect(sustain.peakDbfs).toBeLessThan(-6); // measured −12 dBFS
  });
});
