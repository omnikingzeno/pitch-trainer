import type { DspFrame } from './dspCore';
import { VOICE_RANGE_HIGH_MIDI, VOICE_RANGE_LOW_MIDI, midiToHz } from './pitchMath';

/**
 * Count-based unvoiced noise-floor tracker + Schmitt-trigger voicing gate.
 *
 * Milestone 0 scope: the tracker and hysteresis gate. The mains-hum and
 * octave-folded drone-bleed stationarity guards land in Phase 1a core.
 */

export const UNVOICED_CLARITY = 0.7;
export const DEFAULT_NOISE_CAPACITY = 250;
/** Conservative starting floor; finalized from Milestone 0 debug captures. */
export const DEFAULT_MIN_FLOOR = 0.001;
export const GATE_ON_MULTIPLIER = 2.5;

export const VOICED_ENTER_CLARITY = 0.9;
export const VOICED_REMAIN_CLARITY = 0.8;
export const VOICED_REMAIN_RMS_FRACTION = 0.7;
/** E1 − 50¢ ≈ 40.0 Hz: anything that rounds to E1 or above is in range. */
export const VOICED_MIN_HZ = midiToHz(VOICE_RANGE_LOW_MIDI - 0.5);
/** C7 + 50¢ ≈ 2154 Hz: anything that rounds to C7 or below is in range. */
export const VOICED_MAX_HZ = midiToHz(VOICE_RANGE_HIGH_MIDI + 0.5);

export class NoiseFloorTracker {
  readonly capacity: number;
  readonly minFloor: number;
  private readonly values: Float64Array;
  private count = 0;
  private next = 0;
  private sum = 0;

  constructor(capacity = DEFAULT_NOISE_CAPACITY, minFloor = DEFAULT_MIN_FLOOR) {
    this.capacity = capacity;
    this.minFloor = minFloor;
    this.values = new Float64Array(capacity);
  }

  /**
   * Feed a frame. Only unvoiced frames (clarity < 0.70) are recorded, so a
   * long sustained note never empties the estimate. While `locked` (half-duplex
   * playback lock active) the tracker is frozen.
   */
  update(frame: Pick<DspFrame, 'clarity' | 'rms'>, locked = false): void {
    if (locked || frame.clarity >= UNVOICED_CLARITY) return;
    if (this.count === this.capacity) this.sum -= this.values[this.next];
    else this.count++;
    this.values[this.next] = frame.rms;
    this.sum += frame.rms;
    this.next = (this.next + 1) % this.capacity;
  }

  get sampleCount(): number {
    return this.count;
  }

  /** Mean RMS of the last N unvoiced frames (0 before any are seen). */
  get noiseFloorRms(): number {
    return this.count > 0 ? Math.max(0, this.sum / this.count) : 0;
  }

  /** Enter-voiced RMS threshold: max(noiseFloor × 2.5, minFloor). */
  get gateOn(): number {
    return Math.max(this.noiseFloorRms * GATE_ON_MULTIPLIER, this.minFloor);
  }

  reset(): void {
    this.count = 0;
    this.next = 0;
    this.sum = 0;
  }
}

/** Range-checked Schmitt-trigger voicing gate. */
export class VoicingGate {
  private voiced = false;

  update(frame: Pick<DspFrame, 'clarity' | 'rms' | 'frequencyHz'>, gateOn: number): boolean {
    const inRange = frame.frequencyHz >= VOICED_MIN_HZ && frame.frequencyHz <= VOICED_MAX_HZ;
    this.voiced = this.voiced
      ? inRange && frame.clarity >= VOICED_REMAIN_CLARITY && frame.rms >= VOICED_REMAIN_RMS_FRACTION * gateOn
      : inRange && frame.clarity >= VOICED_ENTER_CLARITY && frame.rms >= gateOn;
    return this.voiced;
  }

  get isVoiced(): boolean {
    return this.voiced;
  }

  reset(): void {
    this.voiced = false;
  }
}
