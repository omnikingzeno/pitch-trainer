import { describe, expect, it } from 'vitest';
import { interleave } from '../src/audio/stereoWav';
import { SONG_SAMPLE_RATE as SR, TRACK_GAIN } from '../src/separation/demucs';
import { DEMUCS, SPLEETER, downloadBytes } from '../src/separation/modelManifest';
import { QUICK_BINS, QUICK_FRAMES, QUICK_SPEC_SIZE, quickPartCount, separateQuickly, type RunQuickModel } from '../src/separation/spleeter';

const tone = (hz: number, seconds: number, level = 0.2) => Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / SR));
const add = (...parts: Float32Array[]) => parts[0].map((_, i) => parts.reduce((s, p) => s + p[i], 0));

/** Stand-in model: below 1 kHz is the voice on the left, and above it on the right. */
const byPitch: RunQuickModel = async (magnitudes) => {
  const voice = new Float32Array(QUICK_SPEC_SIZE);
  const music = new Float32Array(QUICK_SPEC_SIZE);
  const split = Math.round((1000 * 4096) / SR);
  magnitudes.forEach((m, i) => {
    const right = i >= QUICK_SPEC_SIZE / 2;
    (i % QUICK_BINS < split !== right ? voice : music)[i] = m;
  });
  return { voice, music };
};

function matchDb(track: Int16Array, channel: 0 | 1, want: Float32Array): number {
  let signal = 0;
  let error = 0;
  want.forEach((x, i) => {
    signal += (x * TRACK_GAIN) ** 2;
    error += (track[2 * i + channel] / 32767 - x * TRACK_GAIN) ** 2;
  });
  return 10 * Math.log10(signal / error);
}

describe('separateQuickly', { timeout: 30_000 }, () => {
  it('shares out each channel by frequency, across parts and to the very ends', async () => {
    const seconds = 13; // more than one part
    const [low, high] = [tone(330, seconds), tone(3000, seconds)];
    const [low2, high2] = [tone(440, seconds), tone(5000, seconds)];
    const song = interleave(add(low, high), add(low2, high2), TRACK_GAIN);
    const parts: string[] = [];
    const tracks = await separateQuickly(song, byPitch, (done, total) => parts.push(`${done}/${total}`));
    expect(parts).toEqual(['1/2', '2/2']);
    expect(tracks.drums).toBeNull();
    expect(matchDb(tracks.voice, 0, low)).toBeGreaterThan(30);
    expect(matchDb(tracks.band, 0, high)).toBeGreaterThan(30);
    expect(matchDb(tracks.voice, 1, high2)).toBeGreaterThan(30);
    expect(matchDb(tracks.band, 1, low2)).toBeGreaterThan(30);
    expect(song.every((x, i) => Math.abs(tracks.voice[i] + tracks.band[i] - x) <= 1)).toBe(true);
  });

  it('gives the model the levels it was trained on', async () => {
    let loudest = 0;
    const song = interleave(tone(1000, 2, 0.5), tone(1000, 2, 0.5), TRACK_GAIN);
    await separateQuickly(song, async (m) => {
      loudest = m.reduce((a, b) => Math.max(a, b), 0);
      expect(m).toHaveLength(2 * QUICK_FRAMES * QUICK_BINS);
      return { voice: m, music: m };
    });
    // A tone of level a in a Hann window of 4096 samples peaks at a × 4096 / 4.
    expect(loudest / 512).toBeCloseTo(1, 1);
  });

  it('shares sounds above the model’s range like those just below it', async () => {
    const song = interleave(tone(14_000, 2), tone(14_000, 2), TRACK_GAIN);
    const allVoice: RunQuickModel = async (m) => ({ voice: m.map(() => 1), music: new Float32Array(m.length) });
    expect(matchDb((await separateQuickly(song, allVoice)).voice, 0, tone(14_000, 2))).toBeGreaterThan(30);
  });

  it('handles very short songs and silence', async () => {
    expect(quickPartCount(1)).toBe(1);
    const tracks = await separateQuickly(new Int16Array(200), byPitch);
    expect(tracks.voice).toHaveLength(200);
    expect(tracks.band.every((x) => x === 0)).toBe(true);
  });
});

describe('model downloads', () => {
  it('are pinned, and the quick one is much smaller', () => {
    for (const model of [DEMUCS, SPLEETER]) {
      expect(model.baseUrl).toMatch(/\/resolve\/[0-9a-f]{40}\/$/);
      for (const f of model.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(downloadBytes(DEMUCS)).toBeGreaterThan(120e6);
    expect(downloadBytes(SPLEETER)).toBeLessThan(40e6);
  });
});
