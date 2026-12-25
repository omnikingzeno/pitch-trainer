/**
 * Audio processing around the HTDemucs voice/music separation model: the
 * spectrogram it reads, the inverse for what it returns, and splitting a long
 * song into overlapping parts. Pure functions; the model itself is passed in.
 */

import { freeNow } from './freeNow';

export const SONG_SAMPLE_RATE = 44100;
/** Samples per part (7.8 s); fixed by the model. */
export const PART_SAMPLES = 343980;
/** Parts overlap by a quarter and are cross-faded. */
export const PART_STRIDE = Math.floor(PART_SAMPLES * 0.75);
const FFT_SIZE = 4096;
const FFT_BITS = 12;
const HOP = 1024;
/** The model ignores the Nyquist bin. */
export const BINS = FFT_SIZE / 2;
export const SPEC_FRAMES = Math.ceil(PART_SAMPLES / HOP);
const PAD = (HOP / 2) * 3;
const PADDED = SPEC_FRAMES * HOP + 2 * PAD;
/** Spectrogram size of one source: real and imaginary, left and right. */
export const SPEC_SIZE = 4 * BINS * SPEC_FRAMES;

/** Order of the sources in the model's output. */
export const SOURCES = ['drums', 'bass', 'other', 'vocals'] as const;
const DRUMS = 0;
const VOCALS = 3;

/**
 * Tracks are stored 3 dB below the original, because a separated track can peak
 * higher than the finished song it came from.
 */
export const TRACK_GAIN = 0.7;

export type Stereo = readonly [Float32Array, Float32Array];

export interface ModelOutput {
  /** Spectrogram branch: SOURCES × SPEC_SIZE. */
  freq: Float32Array;
  /** Waveform branch: SOURCES × 2 channels × PART_SAMPLES. */
  time: Float32Array;
}

/** Runs the model on one normalised part: `mix` is left then right, `spec` its spectrogram. */
export type RunModel = (mix: Float32Array, spec: Float32Array) => Promise<ModelOutput>;

// ---------------------------------------------------------------------------
// FFT and spectrogram
// ---------------------------------------------------------------------------

const hann = Float64Array.from({ length: FFT_SIZE }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / FFT_SIZE));
const cosTable = Float64Array.from({ length: FFT_SIZE / 2 }, (_, k) => Math.cos((2 * Math.PI * k) / FFT_SIZE));
const sinTable = Float64Array.from({ length: FFT_SIZE / 2 }, (_, k) => Math.sin((2 * Math.PI * k) / FFT_SIZE));
const bitReversed = Uint16Array.from({ length: FFT_SIZE }, (_, i) => {
  let r = 0;
  for (let b = 0; b < FFT_BITS; b++) r |= ((i >> b) & 1) << (FFT_BITS - 1 - b);
  return r;
});
/** Orthonormal scaling, as the model was trained with. */
const SCALE = 1 / Math.sqrt(FFT_SIZE);

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = bitReversed[i];
    if (j <= i) continue;
    const r = re[i];
    const m = im[i];
    re[i] = re[j];
    im[i] = im[j];
    re[j] = r;
    im[j] = m;
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= FFT_SIZE; len <<= 1) {
    const half = len >> 1;
    const step = FFT_SIZE / len;
    for (let i = 0; i < FFT_SIZE; i += len) {
      for (let k = 0; k < half; k++) {
        const c = cosTable[k * step];
        const s = sign * sinTable[k * step];
        const a = i + k;
        const b = a + half;
        const x = re[b] * c - im[b] * s;
        const y = re[b] * s + im[b] * c;
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
    }
  }
}

/** Spectrogram of one part, laid out [L re, L im, R re, R im][bin][frame]. */
export function spectrogram(part: Stereo): Float32Array {
  const out = new Float32Array(SPEC_SIZE);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const padded = new Float32Array(PADDED);
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < PADDED; i++) {
      let j = Math.abs(i - PAD); // mirror at both ends
      if (j >= PART_SAMPLES) j = 2 * (PART_SAMPLES - 1) - j;
      padded[i] = part[c][j];
    }
    const reOff = 2 * c * BINS;
    const imOff = reOff + BINS;
    for (let f = 0; f < SPEC_FRAMES; f++) {
      for (let n = 0; n < FFT_SIZE; n++) re[n] = padded[f * HOP + n] * hann[n];
      im.fill(0);
      fft(re, im, false);
      for (let b = 0; b < BINS; b++) {
        out[(reOff + b) * SPEC_FRAMES + f] = re[b] * SCALE;
        out[(imOff + b) * SPEC_FRAMES + f] = im[b] * SCALE;
      }
    }
  }
  return out;
}

/** Overlapping-window energy, including the two frames the model drops at each end. */
const envelope = new Float64Array(PADDED);
for (let f = -2; f < SPEC_FRAMES + 2; f++) {
  for (let n = 0; n < FFT_SIZE; n++) {
    const i = f * HOP + n;
    if (i >= 0 && i < PADDED) envelope[i] += hann[n] ** 2;
  }
}

/** Waveform of the source whose spectrogram starts at `offset`. */
export function inverseSpectrogram(spec: Float32Array, offset = 0): [Float32Array, Float32Array] {
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const channel = (c: number) => {
    const sum = new Float64Array(PADDED);
    const reOff = 2 * c * BINS;
    const imOff = reOff + BINS;
    for (let f = 0; f < SPEC_FRAMES; f++) {
      re[FFT_SIZE / 2] = im[FFT_SIZE / 2] = 0;
      re[0] = spec[offset + reOff * SPEC_FRAMES + f];
      im[0] = 0;
      for (let b = 1; b < BINS; b++) {
        const r = spec[offset + (reOff + b) * SPEC_FRAMES + f];
        const m = spec[offset + (imOff + b) * SPEC_FRAMES + f];
        re[b] = re[FFT_SIZE - b] = r;
        im[b] = m;
        im[FFT_SIZE - b] = -m;
      }
      fft(re, im, true);
      for (let n = 0; n < FFT_SIZE; n++) sum[f * HOP + n] += re[n] * SCALE * hann[n];
    }
    const out = new Float32Array(PART_SAMPLES);
    for (let i = 0; i < PART_SAMPLES; i++) out[i] = sum[i + PAD] / envelope[i + PAD];
    return out;
  };
  return [channel(0), channel(1)];
}

// ---------------------------------------------------------------------------
// Whole songs
// ---------------------------------------------------------------------------

/** Tracks as interleaved 16-bit stereo, all TRACK_GAIN below the original. */
export interface SplitTracks {
  voice: Int16Array;
  drums: Int16Array;
  /** Everything else: original − voice − drums. */
  band: Int16Array;
}

export class BadModelOutputError extends Error {
  constructor() {
    super('The model’s output does not add up to the song.');
    this.name = 'BadModelOutputError';
  }
}

export function partCount(samples: number): number {
  return Math.max(1, Math.ceil(samples / PART_STRIDE));
}

/** The sources of a working model add up to its input; a miscomputing GPU's do not. */
const MIN_SUM_TO_MIX_DB = 10;

/** Waveform of one source: its spectrogram branch plus its waveform branch. */
function sourceWave({ freq, time }: ModelOutput, source: number): [Float32Array, Float32Array] {
  const wave = inverseSpectrogram(freq, source * SPEC_SIZE);
  for (let c = 0; c < 2; c++) {
    const from = (source * 2 + c) * PART_SAMPLES;
    for (let i = 0; i < PART_SAMPLES; i++) wave[c][i] += time[from + i];
  }
  return wave;
}

function sumsToMix(part: Stereo, waves: readonly Stereo[]): boolean {
  let signal = 0;
  let error = 0;
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < PART_SAMPLES; i++) {
      const x = part[c][i];
      let sum = 0;
      for (const w of waves) sum += w[c][i];
      signal += x * x;
      error += (x - sum) ** 2;
    }
  }
  // Written so that NaN counts as wrong.
  return 10 * Math.log10(signal / (error + 1e-12)) >= MIN_SUM_TO_MIX_DB;
}

const toInt16 = (x: number) => Math.round(Math.max(-32767, Math.min(32767, x)));

/**
 * Split a whole song, given like the tracks: interleaved, TRACK_GAIN below the
 * original. Only one part's worth of audio is held in floating point.
 */
export async function separateSong(song: Int16Array, runModel: RunModel, onPart: (done: number, total: number) => void = () => {}): Promise<SplitTracks> {
  const length = song.length / 2;
  const total = partCount(length);

  // The model expects the whole song at zero mean and unit variance (of its mono sum).
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < length; i++) {
    const m = (song[2 * i] + song[2 * i + 1]) / 2;
    sum += m;
    squares += m * m;
  }
  const mean = sum / length;
  const std = Math.sqrt(Math.max(0, squares / length - mean * mean)) + 1e-8;

  const tracks: SplitTracks = { voice: new Int16Array(length * 2), drums: new Int16Array(length * 2), band: new Int16Array(length * 2) };
  const sources = [VOCALS, DRUMS];
  // Cross-faded sums from the current part's start: voice L, R, drums L, R.
  const pending = Array.from({ length: 4 }, () => new Float32Array(PART_SAMPLES));
  const weight = new Float32Array(PART_SAMPLES);
  let checked = false;

  for (let p = 0; p < total; p++) {
    const start = p * PART_STRIDE;
    const size = Math.min(PART_SAMPLES, length - start);
    // A short last part is centred, with real audio (or silence) around it.
    const lead = Math.floor((PART_SAMPLES - size) / 2);
    const mix = new Float32Array(2 * PART_SAMPLES);
    const part: Stereo = [mix.subarray(0, PART_SAMPLES), mix.subarray(PART_SAMPLES)];
    let energy = 0;
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < PART_SAMPLES; i++) {
        const j = start - lead + i;
        if (j < 0 || j >= length) continue;
        const x = (song[2 * j + c] - mean) / std;
        part[c][i] = x;
        energy += x * x;
      }
    }
    const spec = spectrogram(part);
    // The runner may take ownership of its inputs, so check against a copy.
    const check = !checked && energy / (2 * PART_SAMPLES) > 0.01;
    const original: Stereo = check ? [part[0].slice(), part[1].slice()] : part;
    const output = await runModel(mix, spec);

    const waves = sources.map((s) => sourceWave(output, s));
    if (check) {
      const others = SOURCES.map((_, s) => s).filter((s) => !sources.includes(s)).map((s) => sourceWave(output, s));
      if (!sumsToMix(original, [...waves, ...others])) throw new BadModelOutputError();
      checked = true;
    }

    freeNow(output.freq.buffer, output.time.buffer);

    for (let i = 0; i < size; i++) {
      const w = Math.min(i + 1, PART_SAMPLES - i) / (PART_SAMPLES / 2);
      weight[i] += w;
      for (let t = 0; t < 4; t++) pending[t][i] += w * waves[t >> 1][t & 1][lead + i];
    }

    // The next part does not reach these samples, so they are final.
    const ready = p === total - 1 ? size : PART_STRIDE;
    for (let i = 0; i < ready; i++) {
      for (let c = 0; c < 2; c++) {
        // The model has no notion of a DC offset: leave any with the band.
        const voice = (pending[c][i] / weight[i]) * std;
        const drums = (pending[2 + c][i] / weight[i]) * std;
        const at = (start + i) * 2 + c;
        tracks.voice[at] = toInt16(voice);
        tracks.drums[at] = toInt16(drums);
        tracks.band[at] = toInt16(song[at] - tracks.voice[at] - tracks.drums[at]);
      }
    }
    for (const a of [...pending, weight]) {
      a.copyWithin(0, PART_STRIDE);
      a.fill(0, PART_SAMPLES - PART_STRIDE);
    }
    onPart(p + 1, total);
  }
  return tracks;
}
