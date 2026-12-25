/** 44.1 kHz to 48 kHz, the rate Opus works at. */

// 48000 / 44100 = 160 / 147, so the filter only ever needs 160 different offsets.
const UP = 160;
const DOWN = 147;
const HALF_TAPS = 24;
const TAPS = 2 * HALF_TAPS;
/** Pass band as a share of the original's; the rest rolls off. */
const CUTOFF = 0.96;

let filters: Float32Array[] | null = null;

function makeFilters(): Float32Array[] {
  return Array.from({ length: UP }, (_, phase) => {
    const taps = Float64Array.from({ length: TAPS }, (_, k) => {
      const x = k - HALF_TAPS + 1 - phase / UP;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * CUTOFF * x) / (Math.PI * CUTOFF * x);
      return sinc * (0.42 + 0.5 * Math.cos((Math.PI * x) / HALF_TAPS) + 0.08 * Math.cos((2 * Math.PI * x) / HALF_TAPS));
    });
    const sum = taps.reduce((a, b) => a + b, 0);
    return Float32Array.from(taps, (t) => t / sum);
  });
}

export const framesAt48 = (frames: number) => Math.round((frames * UP) / DOWN);

/** `count` output frames from `start`, of interleaved 16-bit stereo; silence beyond its ends. */
export function resampleTo48(song: Int16Array, start: number, count: number): [Float32Array, Float32Array] {
  filters ??= makeFilters();
  const frames = song.length / 2;
  const left = new Float32Array(count);
  const right = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const at = (start + i) * DOWN;
    const taps = filters[at % UP];
    const first = Math.floor(at / UP) - HALF_TAPS + 1;
    let l = 0;
    let r = 0;
    for (let k = Math.max(0, -first), end = Math.min(TAPS, frames - first); k < end; k++) {
      l += taps[k] * song[2 * (first + k)];
      r += taps[k] * song[2 * (first + k) + 1];
    }
    left[i] = l / 32767;
    right[i] = r / 32767;
  }
  return [left, right];
}
