import { Biquad, ButterworthHighpass4 } from './biquad';
import { McLeodPitchEstimator, type PitchEstimate } from './mpm';

/**
 * One analysis frame, emitted every `hopSize` samples once the window is full.
 * Timestamps are on the Web Audio clock: (absolute frame index / sampleRate).
 */
export interface DspFrame {
  /** End of the analysis window, in ms on the audio clock. */
  timestampMs: number;
  /** Analysis window length in ms (frame start = timestampMs - windowMs). */
  windowMs: number;
  hopSize: number;
  /** Raw MPM estimate in Hz (0 when no pitch). Gating happens downstream. */
  frequencyHz: number;
  clarity: number;
  /** RMS of the band-passed (HPF + LPF) analysis window. */
  rms: number;
  /** max |s| of the raw, pre-filter samples in this hop. */
  rawPeak: number;
  /** Hard clip (|s| ≥ 0.95) or limiter flat-top run in this hop. */
  isClipping: boolean;
  /**
   * Energy ratio above the diagnostic HPF (≈9 kHz) vs. the pre-LPF signal in
   * this hop. null when the diagnostic tap is off or sampleRate < 22050.
   */
  highBandRatio: number | null;
}

export type HopSize = 512 | 1024;

export interface DspCoreOptions {
  sampleRate: number;
  /** Must be a power of two. Default 4096. */
  windowSize?: number;
  hopSize?: HopSize;
  /** DC / handling-thump high-pass. Default 35 Hz (E1 = 41.2 Hz loses < 2 dB). */
  highpassHz?: number;
  /** Breath / sibilance low-pass. Default 3000 Hz (C7 = 2093 Hz loses < 1 dB). */
  lowpassHz?: number;
  /** Ignore MPM candidates below this frequency. Default 30 Hz. */
  minDetectHz?: number;
  /** Ignore MPM candidates above this frequency. Default 2600 Hz (above C7 + 50¢). */
  maxDetectHz?: number;
  /** Diagnostic high-band HPF cutoff. Default 9000 Hz. */
  diagnosticHighpassHz?: number;
}

export const CLIP_HARD_THRESHOLD = 0.95;
export const FLAT_TOP_LEVEL = 0.85;
export const FLAT_TOP_DELTA = 1e-5;
export const FLAT_TOP_MIN_RUN = 6;
export const MIN_DIAGNOSTIC_SAMPLE_RATE = 22050;

export type FrameCallback = (frame: DspFrame) => void;

/**
 * Zero-DOM, zero-allocation-per-hop DSP pipeline:
 *   raw → clip/flat-top detector → HPF 35 Hz → [diagnostic 4th-order HPF tap]
 *       → LPF 3 kHz → 4096-sample ring buffer → RMS + MPM every hop.
 *
 * The exact same class runs inside the AudioWorklet and in Vitest.
 */
export class DspCore {
  readonly sampleRate: number;
  readonly windowSize: number;
  readonly windowMs: number;
  /** Reused for every emitted frame — copy it if you need to keep it. */
  readonly frame: DspFrame;

  private hopSize: HopSize;
  private readonly minDetectHz: number;
  private readonly maxDetectHz: number;
  private readonly mask: number;
  private readonly ring: Float32Array;
  private readonly analysis: Float32Array;
  private readonly hpf: Biquad;
  private readonly lpf: Biquad;
  private readonly diagHpf: ButterworthHighpass4 | null;
  private readonly mpm: McLeodPitchEstimator;
  private readonly estimate: PitchEstimate = { frequencyHz: 0, clarity: 0 };

  private writeIndex = 0;
  private samplesSeen = 0;
  private samplesSinceHop = 0;
  private diagnosticEnabled = false;

  // Per-hop accumulators.
  private hopPeak = 0;
  private hopFlatTop = false;
  private flatRun = 0;
  private prevRaw = 0;
  private hopHighEnergy = 0;
  private hopFullEnergy = 0;

  constructor(options: DspCoreOptions) {
    const {
      sampleRate,
      windowSize = 4096,
      hopSize = 512,
      highpassHz = 35,
      lowpassHz = 3000,
      minDetectHz = 30,
      maxDetectHz = 2600,
      diagnosticHighpassHz = 9000,
    } = options;
    if (windowSize & (windowSize - 1)) throw new RangeError('windowSize must be a power of two');
    this.sampleRate = sampleRate;
    this.windowSize = windowSize;
    this.windowMs = (windowSize / sampleRate) * 1000;
    this.hopSize = hopSize;
    this.minDetectHz = minDetectHz;
    this.maxDetectHz = maxDetectHz;
    this.mask = windowSize - 1;
    this.ring = new Float32Array(windowSize);
    this.analysis = new Float32Array(windowSize);
    this.hpf = Biquad.highpass(sampleRate, highpassHz);
    this.lpf = Biquad.lowpass(sampleRate, Math.min(lowpassHz, sampleRate * 0.45));
    this.diagHpf =
      sampleRate >= MIN_DIAGNOSTIC_SAMPLE_RATE && diagnosticHighpassHz < sampleRate / 2
        ? new ButterworthHighpass4(sampleRate, diagnosticHighpassHz)
        : null;
    this.mpm = new McLeodPitchEstimator(windowSize);
    this.frame = {
      timestampMs: 0,
      windowMs: this.windowMs,
      hopSize,
      frequencyHz: 0,
      clarity: 0,
      rms: 0,
      rawPeak: 0,
      isClipping: false,
      highBandRatio: null,
    };
  }

  get currentHopSize(): HopSize {
    return this.hopSize;
  }

  /** Switch hop size; takes effect at the next hop boundary. */
  setHopSize(hopSize: HopSize): void {
    this.hopSize = hopSize;
  }

  /** Enable the pre-LPF high-band diagnostic tap (no-op below 22.05 kHz). */
  setDiagnosticTap(enabled: boolean): void {
    this.diagnosticEnabled = enabled && this.diagHpf !== null;
    this.diagHpf?.reset();
    this.hopHighEnergy = 0;
    this.hopFullEnergy = 0;
  }

  get diagnosticTapActive(): boolean {
    return this.diagnosticEnabled;
  }

  reset(): void {
    this.ring.fill(0);
    this.hpf.reset();
    this.lpf.reset();
    this.diagHpf?.reset();
    this.writeIndex = 0;
    this.samplesSeen = 0;
    this.samplesSinceHop = 0;
    this.resetHopAccumulators();
    this.flatRun = 0;
    this.prevRaw = 0;
  }

  /**
   * Feed a block of raw mono samples. `startFrame` is the absolute audio-clock
   * frame index of `input[0]` (AudioWorklet `currentFrame`). `onFrame` is called
   * synchronously with `this.frame` for each completed hop.
   */
  process(input: Float32Array, startFrame: number, onFrame: FrameCallback): void {
    const ring = this.ring;
    const mask = this.mask;
    const hpf = this.hpf;
    const lpf = this.lpf;
    const diag = this.diagnosticEnabled ? this.diagHpf : null;

    for (let i = 0; i < input.length; i++) {
      const s = input[i];

      // Pre-filter clipping & limiter flat-top detection on raw samples.
      const a = s < 0 ? -s : s;
      if (a > this.hopPeak) this.hopPeak = a;
      const d = s - this.prevRaw;
      if (a > FLAT_TOP_LEVEL && (d < 0 ? -d : d) < FLAT_TOP_DELTA) {
        if (++this.flatRun >= FLAT_TOP_MIN_RUN) this.hopFlatTop = true;
      } else {
        this.flatRun = 0;
      }
      this.prevRaw = s;

      const h = hpf.process(s);
      if (diag !== null) {
        const hb = diag.process(h);
        this.hopHighEnergy += hb * hb;
        this.hopFullEnergy += h * h;
      }
      ring[this.writeIndex] = lpf.process(h);
      this.writeIndex = (this.writeIndex + 1) & mask;

      this.samplesSeen++;
      this.samplesSinceHop++;
      if (this.samplesSinceHop >= this.hopSize && this.samplesSeen >= this.windowSize) {
        this.samplesSinceHop = 0;
        this.analyze(startFrame + i + 1);
        onFrame(this.frame);
      }
    }
  }

  private analyze(endFrame: number): void {
    const n = this.windowSize;
    const mask = this.mask;
    const ring = this.ring;
    const analysis = this.analysis;
    const start = this.writeIndex; // oldest sample
    let sumSq = 0;
    for (let k = 0; k < n; k++) {
      const v = ring[(start + k) & mask];
      analysis[k] = v;
      sumSq += v * v;
    }

    this.mpm.estimate(analysis, this.sampleRate, this.minDetectHz, this.maxDetectHz, this.estimate);

    const f = this.frame;
    f.timestampMs = (endFrame / this.sampleRate) * 1000;
    f.windowMs = this.windowMs;
    f.hopSize = this.hopSize;
    f.frequencyHz = this.estimate.frequencyHz;
    f.clarity = this.estimate.clarity;
    f.rms = Math.sqrt(sumSq / n);
    f.rawPeak = this.hopPeak;
    f.isClipping = this.hopPeak >= CLIP_HARD_THRESHOLD || this.hopFlatTop;
    f.highBandRatio = this.diagnosticEnabled
      ? this.hopFullEnergy > 1e-12
        ? this.hopHighEnergy / this.hopFullEnergy
        : 0
      : null;

    this.resetHopAccumulators();
  }

  private resetHopAccumulators(): void {
    this.hopPeak = 0;
    this.hopFlatTop = false;
    this.hopHighEnergy = 0;
    this.hopFullEnergy = 0;
  }
}

export function copyFrame(frame: DspFrame): DspFrame {
  return { ...frame };
}
