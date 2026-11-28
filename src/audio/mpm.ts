import { Autocorrelator } from 'pitchy';

/**
 * Zero-allocation McLeod Pitch Method (MPM).
 *
 * pitchy's `PitchDetector.findPitch()` allocates arrays on every call (key
 * maxima list, spread `Math.max`, return tuple), which violates the audio-thread
 * budget. We reuse pitchy's allocation-free FFT `Autocorrelator` and implement
 * the NSDF + key-maximum picking + parabolic refinement here with preallocated
 * buffers. The algorithm mirrors pitchy 4.1 exactly, plus a lag range: key
 * maxima above `maxFrequencyHz` or below `minFrequencyHz` are ignored. Lags
 * beyond half the window are always ignored: too few periods fit, so the NSDF
 * there is unreliable (it produced bogus 11–14 Hz readings at clarity 0.99 from
 * room noise in a real laptop capture).
 */
export interface PitchEstimate {
  frequencyHz: number;
  clarity: number;
}

export class McLeodPitchEstimator {
  readonly inputLength: number;
  /** MPM constant k: pick the first key maximum ≥ k · highest key maximum. */
  clarityThreshold = 0.9;

  private readonly autocorrelator: Autocorrelator<Float64Array>;
  private readonly nsdf: Float64Array;
  private readonly keyIndices: Int32Array;

  constructor(inputLength: number) {
    this.inputLength = inputLength;
    this.autocorrelator = Autocorrelator.forFloat64Array(inputLength);
    this.nsdf = new Float64Array(inputLength);
    // At most one key maximum per positive zero crossing.
    this.keyIndices = new Int32Array((inputLength >> 1) + 1);
  }

  /**
   * Estimate pitch of `input` (length must equal inputLength) into `out`.
   * Writes frequencyHz = 0, clarity = 0 when no pitch can be determined.
   */
  estimate(
    input: Float32Array,
    sampleRate: number,
    minFrequencyHz: number,
    maxFrequencyHz: number,
    out: PitchEstimate,
  ): void {
    const n = this.inputLength;
    const nsdf = this.nsdf;
    this.autocorrelator.autocorrelate(input, nsdf);

    // NSDF (MPM eq. 9) with incremental m'(τ).
    let m = 2 * nsdf[0];
    let i = 0;
    for (; i < n && m > 0; i++) {
      nsdf[i] = (2 * nsdf[i]) / m;
      const head = input[i];
      const tail = input[n - i - 1];
      m -= head * head + tail * tail;
    }
    for (; i < n; i++) nsdf[i] = 0;

    // Key maxima: highest maximum between a positive and a negative zero crossing.
    const minLag = Math.max(1, Math.floor(sampleRate / maxFrequencyHz));
    const maxLag = Math.min(n >> 1, Math.ceil(sampleRate / minFrequencyHz));
    const keys = this.keyIndices;
    let keyCount = 0;
    let looking = false;
    let max = -Infinity;
    let maxIndex = -1;
    for (i = 1; i < n - 1; i++) {
      const prev = nsdf[i - 1];
      const cur = nsdf[i];
      if (prev <= 0 && cur > 0) {
        looking = true;
        maxIndex = i;
        max = cur;
      } else if (prev > 0 && cur <= 0) {
        looking = false;
        if (maxIndex >= minLag && maxIndex <= maxLag && keyCount < keys.length) keys[keyCount++] = maxIndex;
        maxIndex = -1;
      } else if (looking && cur > max) {
        max = cur;
        maxIndex = i;
      }
    }

    if (keyCount === 0) {
      out.frequencyHz = 0;
      out.clarity = 0;
      return;
    }

    let nMax = -Infinity;
    for (let k = 0; k < keyCount; k++) {
      const v = nsdf[keys[k]];
      if (v > nMax) nMax = v;
    }
    const threshold = this.clarityThreshold * nMax;
    let chosen = keys[0];
    for (let k = 0; k < keyCount; k++) {
      if (nsdf[keys[k]] >= threshold) {
        chosen = keys[k];
        break;
      }
    }

    // Parabolic interpolation around the chosen key maximum (MPM §5).
    const y0 = nsdf[chosen - 1];
    const y1 = nsdf[chosen];
    const y2 = nsdf[chosen + 1];
    const a = (y0 + y2) / 2 - y1;
    const b = (y2 - y0) / 2;
    let lag = chosen;
    let peak = y1;
    if (a < 0) {
      const delta = -b / (2 * a);
      lag = chosen + delta;
      peak = y1 + (b * delta) / 2;
    }
    out.frequencyHz = sampleRate / lag;
    out.clarity = Math.min(peak, 1);
  }
}
