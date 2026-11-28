import { copyFrame, type DspFrame, type HopSize } from '../../src/audio/dspCore';
import { PitchPipeline, type PipelineOutput } from '../../src/audio/pitchPipeline';
import { HoldScorer, type HoldScorerOptions, type ScoreState } from '../../src/audio/scoringEngine';
import type { TrackedPitch } from '../../src/audio/pitchTracker';
import { runCore } from './signals';

export const VOICE_HARMONICS = [1, 0.6, 0.4, 0.25, 0.15];

export interface VoiceSpec {
  sampleRate: number;
  seconds: number;
  baseHz: number;
  /** Lead-in of room noise before the note starts. */
  leadMs?: number;
  vibratoCents?: number;
  vibratoHz?: number;
  vibratoPhaseDeg?: number;
  /** Onset scoop: starts `scoopCents` flat and glides up linearly over `scoopMs`. */
  scoopMs?: number;
  scoopCents?: number;
  amplitude?: number;
  /** Extra pitch offset (cents) as a function of time since note start (ms). */
  offsetCents?: (tMs: number) => number;
  harmonics?: readonly number[];
  noiseAmplitude?: number;
}

/** Phase-continuous harmonic voice with vibrato, scoop and a faint noise floor. */
export function synthVoice(spec: VoiceSpec): Float32Array {
  const {
    sampleRate: sr,
    seconds,
    baseHz,
    leadMs = 300,
    vibratoCents = 0,
    vibratoHz = 6,
    vibratoPhaseDeg = 0,
    scoopMs = 0,
    scoopCents = 200,
    amplitude = 0.3,
    offsetCents,
    harmonics = VOICE_HARMONICS,
    noiseAmplitude = 2e-4,
  } = spec;
  const n = Math.round(sr * seconds);
  const out = new Float32Array(n);
  const norm = amplitude / harmonics.reduce((a, b) => a + b, 0);
  const phase0 = (vibratoPhaseDeg * Math.PI) / 180;
  let phase = 0;
  let seed = 987654321;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = noiseAmplitude * (seed / 2 ** 32 - 0.5) * 2;
    const tMs = (i / sr) * 1000 - leadMs;
    if (tMs < 0) {
      out[i] = noise;
      continue;
    }
    let cents = vibratoCents * Math.sin(2 * Math.PI * vibratoHz * (tMs / 1000) + phase0);
    if (tMs < scoopMs) cents -= scoopCents * (1 - tMs / scoopMs);
    if (offsetCents) cents += offsetCents(tMs);
    phase += (2 * Math.PI * baseHz * 2 ** (cents / 1200)) / sr;
    const fade = Math.min(1, tMs / 10);
    let s = 0;
    for (let k = 0; k < harmonics.length; k++) s += harmonics[k] * Math.sin((k + 1) * phase);
    out[i] = s * norm * fade + noise;
  }
  return out;
}

export interface TrackedRow {
  frame: DspFrame;
  pitch: TrackedPitch;
  score: ScoreState;
  suppressedBy: PipelineOutput['suppressedBy'];
  gateVoiced: boolean;
  noiseFloorRms: number;
  droneBleedDetected: boolean;
}

export interface TrackOptions {
  hopSize?: HopSize;
  switchHopAtFrame?: { frame: number; hopSize: HopSize };
  scorer?: HoldScorerOptions;
  setup?: (pipeline: PitchPipeline) => void;
}

/** PCM → DspCore → PitchPipeline → HoldScorer, copying every row. */
export function track(samples: Float32Array, sampleRate: number, opts: TrackOptions = {}): TrackedRow[] {
  const frames = runCore(samples, sampleRate, { hopSize: opts.hopSize, switchHopAtFrame: opts.switchHopAtFrame });
  const pipeline = new PitchPipeline({ sampleRate });
  opts.setup?.(pipeline);
  const scorer = new HoldScorer(opts.scorer ?? { targetAbsCents: 0, tolerance: 'standard', octaveAgnostic: false });
  return frames.map((f) => {
    const out = pipeline.process(f);
    const score = scorer.update(out.pitch);
    return {
      frame: copyFrame(f),
      pitch: { ...out.pitch },
      score: { ...score },
      suppressedBy: out.suppressedBy,
      gateVoiced: out.gateVoiced,
      noiseFloorRms: out.noiseFloorRms,
      droneBleedDetected: out.droneBleedDetected,
    };
  });
}

/** Audio time (ms) of a frame's analysis-window centre relative to note start. */
export function noteTimeMs(row: TrackedRow, leadMs = 300): number {
  return row.frame.timestampMs - leadMs;
}
