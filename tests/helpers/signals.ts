import { DspCore, copyFrame, type DspCoreOptions, type DspFrame, type HopSize } from '../../src/audio/dspCore';

export const RENDER_QUANTUM = 128;

/** Sum of harmonics; `amps[k]` is the amplitude of harmonic k+1. */
export function harmonicTone(
  sampleRate: number,
  hz: number,
  seconds: number,
  amps: readonly number[],
  phase = 0,
): Float32Array {
  const n = Math.round(sampleRate * seconds);
  const out = new Float32Array(n);
  const w = (2 * Math.PI * hz) / sampleRate;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < amps.length; k++) {
      if (amps[k] !== 0 && (k + 1) * hz < sampleRate / 2) s += amps[k] * Math.sin((k + 1) * (w * i + phase));
    }
    out[i] = s;
  }
  return out;
}

export function sine(sampleRate: number, hz: number, seconds: number, amplitude = 0.5): Float32Array {
  return harmonicTone(sampleRate, hz, seconds, [amplitude]);
}

/** Band-limited sawtooth (harmonics 1/k up to Nyquist), peak-normalized. */
export function sawtooth(sampleRate: number, hz: number, seconds: number, amplitude = 0.5): Float32Array {
  const count = Math.floor(sampleRate / 2 / hz);
  const amps = Array.from({ length: count }, (_, k) => 1 / (k + 1));
  return normalize(harmonicTone(sampleRate, hz, seconds, amps), amplitude);
}

export function normalize(x: Float32Array, peak: number): Float32Array {
  let max = 0;
  for (const v of x) max = Math.max(max, Math.abs(v));
  const g = max > 0 ? peak / max : 0;
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}

export function dbToGain(db: number): number {
  return 10 ** (db / 20);
}

export interface RunOptions extends Partial<Omit<DspCoreOptions, 'sampleRate'>> {
  startFrame?: number;
  /** Switch hop size when this absolute frame index is reached. */
  switchHopAtFrame?: { frame: number; hopSize: HopSize };
  diagnosticTap?: boolean;
}

/** Feed samples through a fresh DspCore in 128-frame render quanta. */
export function runCore(samples: Float32Array, sampleRate: number, opts: RunOptions = {}): DspFrame[] {
  const core = new DspCore({ sampleRate, ...opts });
  if (opts.diagnosticTap) core.setDiagnosticTap(true);
  const frames: DspFrame[] = [];
  const collect = (f: DspFrame) => frames.push(copyFrame(f));
  const start = opts.startFrame ?? 0;
  for (let off = 0; off < samples.length; off += RENDER_QUANTUM) {
    const absolute = start + off;
    if (opts.switchHopAtFrame && absolute >= opts.switchHopAtFrame.frame) {
      core.setHopSize(opts.switchHopAtFrame.hopSize);
    }
    core.process(samples.subarray(off, Math.min(off + RENDER_QUANTUM, samples.length)), absolute, collect);
  }
  return frames;
}

/** Frames whose analysis window starts at or after `ms` (skips filter warm-up). */
export function settledFrames(frames: DspFrame[], ms = 100): DspFrame[] {
  return frames.filter((f) => f.timestampMs - f.windowMs >= ms);
}

export function centsError(hz: number, refHz: number): number {
  return 1200 * Math.log2(hz / refHz);
}
