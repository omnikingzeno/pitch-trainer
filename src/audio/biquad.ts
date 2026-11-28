/**
 * Direct Form II Transposed biquad filters (RBJ Audio-EQ-Cookbook coefficients).
 *
 * Zero-DOM, zero-allocation per sample: safe to run inside an AudioWorklet and
 * in Vitest with identical numerics.
 */

/** Butterworth Q for a single 2nd-order section. */
export const BUTTERWORTH_Q = Math.SQRT1_2;

/** Section Qs for a 4th-order Butterworth built from two cascaded biquads. */
export const BUTTERWORTH4_Q: readonly [number, number] = [
  1 / (2 * Math.cos(Math.PI / 8)), // ≈ 0.5412
  1 / (2 * Math.cos((3 * Math.PI) / 8)), // ≈ 1.3066
];

export class Biquad {
  b0 = 1;
  b1 = 0;
  b2 = 0;
  a1 = 0;
  a2 = 0;
  z1 = 0;
  z2 = 0;

  static lowpass(sampleRate: number, cutoffHz: number, q = BUTTERWORTH_Q): Biquad {
    return new Biquad().setLowpass(sampleRate, cutoffHz, q);
  }

  static highpass(sampleRate: number, cutoffHz: number, q = BUTTERWORTH_Q): Biquad {
    return new Biquad().setHighpass(sampleRate, cutoffHz, q);
  }

  /** Recompute low-pass coefficients. Filter state (z1, z2) is preserved. */
  setLowpass(sampleRate: number, cutoffHz: number, q = BUTTERWORTH_Q): this {
    assertCutoff(sampleRate, cutoffHz);
    const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = (1 - cos) / 2 / a0;
    this.b1 = (1 - cos) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    return this;
  }

  /** Recompute high-pass coefficients. Filter state (z1, z2) is preserved. */
  setHighpass(sampleRate: number, cutoffHz: number, q = BUTTERWORTH_Q): this {
    assertCutoff(sampleRate, cutoffHz);
    const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = (1 + cos) / 2 / a0;
    this.b1 = -(1 + cos) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    return this;
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  /** DC gain of the current coefficients: H(z = 1). */
  dcGain(): number {
    return (this.b0 + this.b1 + this.b2) / (1 + this.a1 + this.a2);
  }

  /**
   * Set the internal state to the steady state for a constant input `value`,
   * so the next output equals `value * dcGain()` with no transient.
   * Used to seed the 1.5 Hz vibrato filter from a settle-window mean.
   */
  seedSteadyState(value: number): void {
    const y = value * this.dcGain();
    this.z2 = this.b2 * value - this.a2 * y;
    this.z1 = this.b1 * value - this.a1 * y + this.z2;
  }

  /** Magnitude response |H(e^{jω})| at `freqHz` (test & diagnostics helper). */
  magnitudeAt(sampleRate: number, freqHz: number): number {
    const w = (2 * Math.PI * freqHz) / sampleRate;
    const c1 = Math.cos(w);
    const s1 = Math.sin(w);
    const c2 = Math.cos(2 * w);
    const s2 = Math.sin(2 * w);
    const nr = this.b0 + this.b1 * c1 + this.b2 * c2;
    const ni = -(this.b1 * s1 + this.b2 * s2);
    const dr = 1 + this.a1 * c1 + this.a2 * c2;
    const di = -(this.a1 * s1 + this.a2 * s2);
    return Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  }
}

/** 4th-order Butterworth high-pass from two cascaded 2nd-order sections. */
export class ButterworthHighpass4 {
  readonly s1: Biquad;
  readonly s2: Biquad;

  constructor(sampleRate: number, cutoffHz: number) {
    this.s1 = Biquad.highpass(sampleRate, cutoffHz, BUTTERWORTH4_Q[0]);
    this.s2 = Biquad.highpass(sampleRate, cutoffHz, BUTTERWORTH4_Q[1]);
  }

  process(x: number): number {
    return this.s2.process(this.s1.process(x));
  }

  reset(): void {
    this.s1.reset();
    this.s2.reset();
  }

  magnitudeAt(sampleRate: number, freqHz: number): number {
    return this.s1.magnitudeAt(sampleRate, freqHz) * this.s2.magnitudeAt(sampleRate, freqHz);
  }
}

function assertCutoff(sampleRate: number, cutoffHz: number): void {
  if (!(cutoffHz > 0 && cutoffHz < sampleRate / 2)) {
    throw new RangeError(`Cutoff ${cutoffHz} Hz must be in (0, ${sampleRate / 2}) Hz`);
  }
}
