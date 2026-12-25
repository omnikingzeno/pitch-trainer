/** The Fourier transform both separation models use. */

export const FFT_SIZE = 4096;
const FFT_BITS = 12;
/** Samples from one frame to the next. */
export const HOP = 1024;

export const hann = Float64Array.from({ length: FFT_SIZE }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / FFT_SIZE));
const cosTable = Float64Array.from({ length: FFT_SIZE / 2 }, (_, k) => Math.cos((2 * Math.PI * k) / FFT_SIZE));
const sinTable = Float64Array.from({ length: FFT_SIZE / 2 }, (_, k) => Math.sin((2 * Math.PI * k) / FFT_SIZE));
const bitReversed = Uint16Array.from({ length: FFT_SIZE }, (_, i) => {
  let r = 0;
  for (let b = 0; b < FFT_BITS; b++) r |= ((i >> b) & 1) << (FFT_BITS - 1 - b);
  return r;
});

/** In-place and unscaled. */
export function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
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
