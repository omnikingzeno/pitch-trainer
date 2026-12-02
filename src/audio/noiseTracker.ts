import type { DspFrame } from './dspCore';
import { VOICE_RANGE_HIGH_MIDI, VOICE_RANGE_LOW_MIDI, midiToHz } from './pitchMath';

/**
 * Count-based unvoiced noise-floor tracker + Schmitt-trigger voicing gate.
 *
 * plus the mains-hum and octave-folded drone-bleed stationarity guards.
 */

export const UNVOICED_CLARITY = 0.7;
export const DEFAULT_NOISE_CAPACITY = 250;
/**
 * Absolute backstop for the gate (−80 dBFS). The measured room floor sets the
 * gate almost everywhere; this only matters in near-silent rooms with low-gain
 * mics. Calibrated on Vocadito attenuated by 24 and 36 dB plus −86 dBFS
 * converter noise: 0.001 (−60 dBFS) cut voicing recall to 85% and 53% (worst
 * clips 49% and 0%); 1e-4 keeps 90% at every level with no extra false voicing.
 */
export const DEFAULT_MIN_FLOOR = 1e-4;
export const GATE_ON_MULTIPLIER = 2.5;
/** Quantile of the unvoiced-frame buffer used as the noise floor (see NoiseFloorTracker). */
export const NOISE_FLOOR_QUANTILE = 0.25;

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
  /** Quantile of the buffer used as the floor; null = arithmetic mean. */
  readonly quantile: number | null;
  private readonly values: Float64Array;
  private readonly sorted: Float64Array;
  private count = 0;
  private next = 0;
  private sum = 0;
  private cached = 0;
  private dirty = true;

  constructor(capacity = DEFAULT_NOISE_CAPACITY, minFloor = DEFAULT_MIN_FLOOR, quantile: number | null = NOISE_FLOOR_QUANTILE) {
    this.capacity = capacity;
    this.minFloor = minFloor;
    this.quantile = quantile;
    this.values = new Float64Array(capacity);
    this.sorted = new Float64Array(capacity);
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
    this.dirty = true;
  }

  /** Fold a known non-voice level (e.g. confirmed mains hum) into the floor. */
  addNoise(rms: number): void {
    this.update({ clarity: 0, rms });
  }

  get sampleCount(): number {
    return this.count;
  }

  /**
   * Noise floor of the last N unvoiced frames (0 before any are seen).
   *
   * A low quantile rather than the mean: in real singing most low-clarity
   * frames are consonants, breaths and note edges that are far louder than
   * the room, and a mean lets them lift the floor above the voice itself.
   */
  get noiseFloorRms(): number {
    if (this.count === 0) return 0;
    if (this.quantile === null) return Math.max(0, this.sum / this.count);
    if (this.dirty) {
      const s = this.sorted.subarray(0, this.count);
      s.set(this.values.subarray(0, this.count));
      s.sort();
      this.cached = s[Math.round(this.quantile * (this.count - 1))];
      this.dirty = false;
    }
    return this.cached;
  }

  /** Enter-voiced RMS threshold: max(noiseFloor × 2.5, minFloor). */
  get gateOn(): number {
    return Math.max(this.noiseFloorRms * GATE_ON_MULTIPLIER, this.minFloor);
  }

  reset(): void {
    this.count = 0;
    this.next = 0;
    this.sum = 0;
    this.dirty = true;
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

// ---------------------------------------------------------------------------
// Stationarity guards
// ---------------------------------------------------------------------------

/** Mains fundamentals and low harmonics that can masquerade as sung notes. */
export const MAINS_HUM_HZ = [50, 60, 100, 120, 150, 180] as const;
export const HUM_MATCH_CENTS = 15;
export const STATIONARY_SPREAD_CENTS = 2;
export const HUM_CONFIRM_MS = 1500;
export const HUM_RECONFIRM_MS = 200;
export const DRONE_MATCH_CENTS = 2.5;
export const DRONE_CONFIRM_MS = 1200;

/**
 * Tracks one run of consecutive frames and reports whether the last
 * `windowMs` of it stayed within `STATIONARY_SPREAD_CENTS`. Real voices
 * (even "straight" tones) wander by more than 2 cents; mains hum and
 * electronic drones do not.
 */
class StationaryRun {
  private readonly t = new Float64Array(512);
  private readonly c = new Float64Array(512);
  private count = 0;
  private next = 0;
  private startMs = -1;

  reset(): void {
    this.count = 0;
    this.next = 0;
    this.startMs = -1;
  }

  push(timestampMs: number, cents: number): void {
    if (this.startMs < 0) this.startMs = timestampMs;
    this.t[this.next] = timestampMs;
    this.c[this.next] = cents;
    this.next = (this.next + 1) % this.t.length;
    if (this.count < this.t.length) this.count++;
  }

  /** True when the run has lasted ≥ windowMs and its last windowMs spread < 2¢. */
  isStationary(nowMs: number, windowMs: number): boolean {
    if (this.startMs < 0 || nowMs - this.startMs < windowMs) return false;
    let min = Infinity;
    let max = -Infinity;
    for (let k = 0; k < this.count; k++) {
      if (nowMs - this.t[k] <= windowMs) {
        const v = this.c[k];
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return max - min < STATIONARY_SPREAD_CENTS;
  }
}

/**
 * Mains-hum guard with fast-reconfirm session memory. A voiced pitch within
 * ±15¢ of a mains frequency that stays within a 2¢ spread for > 1.5 s is hum.
 * The bucket is then cached, and later reappearances need only 200 ms — but
 * the 2¢ spread test always applies, so a singer near that pitch is never
 * muted blindly.
 */
export class MainsHumGuard {
  enabled = true;
  private readonly run = new StationaryRun();
  private bucket = -1;
  private readonly cached = new Set<number>();
  private suppressing = false;

  /** Returns true when this frame should be treated as hum (not voice). */
  update(timestampMs: number, voiced: boolean, frequencyHz: number): boolean {
    if (!this.enabled || !voiced || !(frequencyHz > 0)) return this.breakRun();
    let match = -1;
    let cents = 0;
    for (let i = 0; i < MAINS_HUM_HZ.length; i++) {
      const c = 1200 * Math.log2(frequencyHz / MAINS_HUM_HZ[i]);
      if (Math.abs(c) <= HUM_MATCH_CENTS) {
        match = i;
        cents = c;
        break;
      }
    }
    if (match < 0) return this.breakRun();
    if (match !== this.bucket) {
      this.breakRun();
      this.bucket = match;
    }
    this.run.push(timestampMs, cents);
    const windowMs = this.cached.has(match) ? HUM_RECONFIRM_MS : HUM_CONFIRM_MS;
    this.suppressing = this.run.isStationary(timestampMs, windowMs);
    if (this.suppressing) this.cached.add(match);
    return this.suppressing;
  }

  get cachedBucketsHz(): number[] {
    return [...this.cached].map((i) => MAINS_HUM_HZ[i]);
  }

  get isSuppressing(): boolean {
    return this.suppressing;
  }

  resetSession(): void {
    this.breakRun();
    this.cached.clear();
  }

  private breakRun(): false {
    this.run.reset();
    this.bucket = -1;
    this.suppressing = false;
    return false;
  }
}

/**
 * Octave-folded drone-bleed guard: when the "Using headphones" drone is on
 * but actually playing through speakers, the mic hears a perfectly steady
 * tone at the drone's pitch class (often an octave up on phone speakers).
 */
export class DroneBleedGuard {
  private droneAbsCents: number | null = null;
  private readonly run = new StationaryRun();
  private suppressing = false;
  private detected = false;

  setDrone(frequencyHz: number | null): void {
    this.droneAbsCents = frequencyHz && frequencyHz > 0 ? 1200 * Math.log2(frequencyHz / 440) : null;
    this.run.reset();
    this.suppressing = false;
    this.detected = false;
  }

  /** Returns true when this frame is drone bleed (not voice). */
  update(timestampMs: number, voiced: boolean, frequencyHz: number): boolean {
    if (this.droneAbsCents === null || !voiced || !(frequencyHz > 0)) return this.breakRun();
    const e = 1200 * Math.log2(frequencyHz / 440) - this.droneAbsCents;
    const folded = ((((e + 600) % 1200) + 1200) % 1200) - 600;
    if (Math.abs(folded) > DRONE_MATCH_CENTS) return this.breakRun();
    this.run.push(timestampMs, folded);
    this.suppressing = this.run.isStationary(timestampMs, DRONE_CONFIRM_MS);
    if (this.suppressing) this.detected = true;
    return this.suppressing;
  }

  /** Sticky until the drone changes: drives the "use headphones" banner. */
  get bleedDetected(): boolean {
    return this.detected;
  }

  private breakRun(): false {
    this.run.reset();
    this.suppressing = false;
    return false;
  }
}
