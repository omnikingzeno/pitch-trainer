/**
 * Audio processing around Spleeter, a small voice/music separation model. It
 * reads how loud each frequency is and estimates the same for the voice and for
 * the music; from those, each frequency of the song is shared out between them.
 */
import { FFT_SIZE, HOP, fft, hann } from './fft';
import { TRACK_GAIN, toInt16, type SplitTracks } from './demucs';

/** Fixed by the model: 11.9 s at a time, up to 11 kHz. */
export const QUICK_FRAMES = 512;
export const QUICK_BINS = 1024;
/** Two channels × QUICK_FRAMES × QUICK_BINS. */
export const QUICK_SPEC_SIZE = 2 * QUICK_FRAMES * QUICK_BINS;

/** Runs the model on one part's magnitudes. */
export type RunQuickModel = (magnitudes: Float32Array) => Promise<{ voice: Float32Array; music: Float32Array }>;

/** The first frame starts this long before the song, so that every sample is in four frames. */
const LEAD = FFT_SIZE - HOP;
const PART_SAMPLES = QUICK_FRAMES * HOP;
/** Four squared, overlapping Hann windows add up to this, times the size of an unscaled FFT. */
const OVERLAP_GAIN = 1.5 * FFT_SIZE;
/** Above the model's highest frequency, use its average over this many bins below it. */
const TOP_BINS = 200;

export function quickPartCount(samples: number): number {
  return Math.ceil(Math.ceil((samples + LEAD) / HOP) / QUICK_FRAMES);
}

/** Split a song given like the tracks: interleaved, TRACK_GAIN below the original. */
export async function separateQuickly(song: Int16Array, runModel: RunQuickModel, onPart: (done: number, total: number) => void = () => {}): Promise<SplitTracks> {
  const length = song.length / 2;
  const total = quickPartCount(length);
  const toModel = 1 / (32767 * TRACK_GAIN);
  const tracks = { voice: new Int16Array(song.length), drums: null, band: new Int16Array(song.length) };

  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  // Left and right share one transform, as its real and imaginary parts.
  const spectra = new Float32Array(QUICK_FRAMES * 2 * FFT_SIZE);
  const half = FFT_SIZE / 2;
  const share = [new Float32Array(half + 1), new Float32Array(half + 1)];
  const sum = [new Float32Array(PART_SAMPLES + LEAD), new Float32Array(PART_SAMPLES + LEAD)];

  for (let p = 0; p < total; p++) {
    const start = p * PART_SAMPLES - LEAD;
    const magnitudes = new Float32Array(QUICK_SPEC_SIZE);
    for (let f = 0; f < QUICK_FRAMES; f++) {
      const from = start + f * HOP;
      for (let n = 0; n < FFT_SIZE; n++) {
        const i = from + n;
        const inside = i >= 0 && i < length;
        re[n] = inside ? song[2 * i] * hann[n] : 0;
        im[n] = inside ? song[2 * i + 1] * hann[n] : 0;
      }
      fft(re, im, false);
      spectra.set(re, 2 * f * FFT_SIZE);
      spectra.set(im, (2 * f + 1) * FFT_SIZE);
      for (let b = 0; b < QUICK_BINS; b++) {
        const m = (FFT_SIZE - b) % FFT_SIZE;
        magnitudes[f * QUICK_BINS + b] = (toModel / 2) * Math.hypot(re[b] + re[m], im[b] - im[m]);
        magnitudes[(QUICK_FRAMES + f) * QUICK_BINS + b] = (toModel / 2) * Math.hypot(im[b] + im[m], re[m] - re[b]);
      }
    }

    const { voice, music } = await runModel(magnitudes);

    for (let f = 0; f < QUICK_FRAMES; f++) {
      for (const [c, s] of share.entries()) {
        const at = (c * QUICK_FRAMES + f) * QUICK_BINS;
        let top = 0;
        for (let b = 0; b < QUICK_BINS; b++) {
          const v = voice[at + b] ** 2;
          s[b] = (v + 5e-11) / (v + music[at + b] ** 2 + 1e-10);
          if (b >= QUICK_BINS - TOP_BINS) top += s[b] / TOP_BINS;
        }
        s.fill(top, QUICK_BINS);
      }
      const zr = spectra.subarray(2 * f * FFT_SIZE, (2 * f + 1) * FFT_SIZE);
      const zi = spectra.subarray((2 * f + 1) * FFT_SIZE, (2 * f + 2) * FFT_SIZE);
      const [left, right] = share;
      for (let b = 0; b < FFT_SIZE; b++) {
        const m = (FFT_SIZE - b) % FFT_SIZE;
        const k = Math.min(b, FFT_SIZE - b);
        // Where both channels are shared out alike this is a plain scaling; the rest is the difference.
        const same = (left[k] + right[k]) / 2;
        const apart = (left[k] - right[k]) / 2;
        re[b] = same * zr[b] + apart * zr[m];
        im[b] = same * zi[b] - apart * zi[m];
      }
      fft(re, im, true);
      for (let n = 0; n < FFT_SIZE; n++) {
        sum[0][f * HOP + n] += (re[n] * hann[n]) / OVERLAP_GAIN;
        sum[1][f * HOP + n] += (im[n] * hann[n]) / OVERLAP_GAIN;
      }
    }

    // The next part does not reach these samples, so they are final.
    for (let i = Math.max(0, -start), end = Math.min(PART_SAMPLES, length - start); i < end; i++) {
      for (let c = 0; c < 2; c++) {
        const at = 2 * (start + i) + c;
        tracks.voice[at] = toInt16(sum[c][i]);
        tracks.band[at] = toInt16(song[at] - tracks.voice[at]);
      }
    }
    for (const s of sum) {
      s.copyWithin(0, PART_SAMPLES);
      s.fill(0, LEAD);
    }
    onPart(p + 1, total);
  }
  return tracks;
}
