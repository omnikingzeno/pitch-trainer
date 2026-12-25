import { interleave } from '../src/audio/stereoWav';
import { describe, expect, it } from 'vitest';
import {
  BINS, BadModelOutputError, PART_SAMPLES, PART_STRIDE, SONG_SAMPLE_RATE, SPEC_FRAMES, SPEC_SIZE, TRACK_GAIN,
  inverseSpectrogram, partCount, separateSong, spectrogram, type RunModel, type Stereo,
} from '../src/separation/demucs';
import { MODEL_BASE_URL, MODEL_BYTES, MODEL_OUTPUTS, MODEL_PIECES } from '../src/separation/modelManifest';

const SR = SONG_SAMPLE_RATE;
/** Different chords left and right, with slow swells, so mix-ups of time or channel show. */
function testSong(seconds: number): Stereo {
  const n = Math.round(seconds * SR);
  const make = (freqs: number[]) =>
    Float32Array.from({ length: n }, (_, i) => {
      const swell = 0.6 + 0.4 * Math.sin((2 * Math.PI * i) / SR / 3);
      return freqs.reduce((s, f) => s + 0.12 * swell * Math.sin((2 * Math.PI * f * i) / SR), 0);
    });
  return [make([220, 277.2, 1500]), make([330, 415.3, 3100])];
}
/** As songs are handed to the splitter. */
const stored = ([left, right]: Stereo) => interleave(left, right, TRACK_GAIN);
const db = (signal: number, error: number) => 10 * Math.log10(signal / (error + 1e-20));

/** Stand-in model: the voice is 60% of the song and drums 30%, via different output branches. */
const fakeModel: RunModel = async (mix, spec) => {
  const freq = new Float32Array(4 * SPEC_SIZE);
  const time = new Float32Array(8 * PART_SAMPLES);
  for (let i = 0; i < SPEC_SIZE; i++) freq[3 * SPEC_SIZE + i] = 0.6 * spec[i];
  for (let i = 0; i < 2 * PART_SAMPLES; i++) {
    time[i] = 0.3 * mix[i]; // drums
    time[2 * PART_SAMPLES + i] = 0.1 * mix[i]; // bass
  }
  return { freq, time };
};

describe('spectrogram', { timeout: 30_000 }, () => {
  it('puts a tone in the right bin and channel, and inverts back to the same audio', () => {
    const [left, right] = testSong(PART_SAMPLES / SR);
    const tone = left.map((_, i) => Math.sin((2 * Math.PI * 1000 * i) / SR));
    const spec = spectrogram([tone, new Float32Array(PART_SAMPLES)]);
    const power = (b: number) => spec[b * SPEC_FRAMES + 100] ** 2 + spec[(BINS + b) * SPEC_FRAMES + 100] ** 2;
    const loudest = Array.from({ length: BINS }, (_, b) => b).reduce((a, b) => (power(b) > power(a) ? b : a));
    expect(loudest).toBe(Math.round((1000 * 4096) / SR));
    expect(spec.subarray(SPEC_SIZE / 2).every((v) => v === 0)).toBe(true);

    const back = inverseSpectrogram(spectrogram([left, right]));
    for (const [c, original] of [left, right].entries()) {
      let s = 0;
      let e = 0;
      // The outermost frames are dropped, as the model does; overlapping parts cover them.
      for (let i = 2048; i < PART_SAMPLES - 2048; i++) {
        s += original[i] ** 2;
        e += (original[i] - back[c][i]) ** 2;
      }
      expect(db(s, e)).toBeGreaterThan(60);
    }
  });
});

describe('separateSong', { timeout: 60_000 }, () => {
  it('rebuilds each track over a song of several overlapping parts', async () => {
    const song = testSong(15);
    const parts: string[] = [];
    const tracks = await separateSong(stored(song), fakeModel, (done, total) => parts.push(`${done}/${total}`));
    expect(parts).toEqual(['1/3', '2/3', '3/3']);
    for (const [name, share] of [['voice', 0.6], ['drums', 0.3], ['band', 0.1]] as const) {
      let s = 0;
      let e = 0;
      for (let i = 3000; i < song[0].length - 3000; i++) {
        for (let c = 0; c < 2; c++) {
          const want = song[c][i] * share * TRACK_GAIN;
          s += want ** 2;
          e += (tracks[name][2 * i + c] / 32767 - want) ** 2;
        }
      }
      expect(db(s, e), name).toBeGreaterThan(40);
    }
    // The three tracks always add up to the song, even at its very ends.
    for (let i = 0; i < song[0].length; i += 7) {
      const sum = (tracks.voice[2 * i] + tracks.drums[2 * i] + tracks.band[2 * i]) / 32767;
      expect(Math.abs(sum - song[0][i] * TRACK_GAIN)).toBeLessThan(1e-4);
    }
  });

  it('handles a song shorter than one part, and silence', async () => {
    const short = await separateSong(stored(testSong(2)), fakeModel);
    expect(short.voice).toHaveLength(2 * 2 * SR);
    expect(short.voice.some((v) => Math.abs(v) > 1000)).toBe(true);
    const silent = await separateSong(new Int16Array(2 * SR), fakeModel);
    expect(silent.band.every((v) => v === 0)).toBe(true);
    expect(partCount(1)).toBe(1);
    expect(partCount(PART_STRIDE + 1)).toBe(2);
  });

  it('rejects a model whose tracks do not add up to the song, or are not numbers', async () => {
    const song = stored(testSong(2));
    const wrong: RunModel = async () => ({ freq: new Float32Array(4 * SPEC_SIZE).fill(0.5), time: new Float32Array(8 * PART_SAMPLES) });
    const nan: RunModel = async () => ({ freq: new Float32Array(4 * SPEC_SIZE).fill(NaN), time: new Float32Array(8 * PART_SAMPLES) });
    await expect(separateSong(song, wrong)).rejects.toThrow(BadModelOutputError);
    await expect(separateSong(song, nan)).rejects.toThrow(BadModelOutputError);
  });
});

describe('model manifest', () => {
  it('is pinned, and every piece only reads what an earlier one wrote', () => {
    expect(MODEL_BASE_URL).toMatch(/\/resolve\/[0-9a-f]{40}\/$/);
    expect(MODEL_BYTES).toBeGreaterThan(120e6);
    const known = new Set(['mix', 'mag']);
    for (const p of MODEL_PIECES) {
      expect(p.sha256).toMatch(/^[0-9a-f]{64}$/);
      for (const name of p.inputs) expect(known.has(name), `${p.file} reads ${name}`).toBe(true);
      p.outputs.forEach((o) => known.add(o));
    }
    for (const name of Object.values(MODEL_OUTPUTS)) expect(known.has(name)).toBe(true);
  });
});
