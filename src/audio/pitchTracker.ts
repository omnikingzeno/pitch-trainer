/**
 * Module D: absolute-pitch guards and the vibrato-fair scoring path.
 *
 * Everything runs on continuous absolute cents (relative to A4); octave
 * folding happens later, in the scoring engine. Two outputs per frame:
 *   - display: short time-based median (responsive needle)
 *   - scoring: 400 ms fixed settle → seeded from the trailing 170 ms mean →
 *     2nd-order 1.5 Hz Butterworth low-pass at the control (hop) rate.
 * Short dropouts (≤ graceMs) freeze all state; longer ones end the note.
 */
import { Biquad } from './biquad';
import type { HopSize } from './dspCore';
import { graceMs as graceMsFor, hzToAbsCents, octaveConfirmMs as octaveConfirmMsFor } from './pitchMath';

export const DISPLAY_MEDIAN_MS = 60;
export const SETTLE_MS = 400;
export const SEED_MS = 170;
export const VIBRATO_CUTOFF_HZ = 1.5;
/** Jumps this close to ±1200 / ±2400 cents are treated as suspected octave errors. */
export const OCTAVE_JUMP_TOLERANCE_CENTS = 150;

export interface PitchTrackerOptions {
  sampleRate: number;
  windowSize?: number;
  hopSize?: HopSize;
}

export interface TrackedPitch {
  timestampMs: number;
  /** A note is in progress (voiced now, or bridging a short dropout). */
  active: boolean;
  /** This frame was a dropout bridged by the grace period (state frozen). */
  inGrace: boolean;
  /** Audio-clock time of the first voiced frame of the current note. */
  noteOnsetMs: number | null;
  /** Median-smoothed absolute cents for the needle; null when silent. */
  displayAbsCents: number | null;
  /** 1.5 Hz-filtered absolute cents; null while settling or silent. */
  scoringAbsCents: number | null;
  settling: boolean;
  /** True only on the frame where the 400 ms settle completed. */
  justSettled: boolean;
}

export class PitchTracker {
  readonly sampleRate: number;
  readonly windowSize: number;
  readonly octaveConfirmMs: number;
  readonly graceMs: number;
  readonly output: TrackedPitch;

  private hopSize: HopSize;
  private readonly lpf: Biquad;

  // Note state
  private inNote = false;
  private onsetMs = 0;
  private lastAcceptedMs = 0;
  private refCents = 0;
  private pendingJumpStartMs = -1;
  private pendingJumpCents = 0;

  // Display median ring (time, cents)
  private readonly medT = new Float64Array(32);
  private readonly medC = new Float64Array(32);
  private medCount = 0;
  private medNext = 0;
  private readonly medScratch = new Float64Array(32);
  private lastDisplay: number | null = null;

  // Settle buffer
  private readonly settleT = new Float64Array(128);
  private readonly settleC = new Float64Array(128);
  private settleCount = 0;
  private settling = false;
  private lastScoring: number | null = null;

  constructor(options: PitchTrackerOptions) {
    this.sampleRate = options.sampleRate;
    this.windowSize = options.windowSize ?? 4096;
    this.hopSize = options.hopSize ?? 512;
    this.octaveConfirmMs = octaveConfirmMsFor(this.windowSize, this.sampleRate);
    this.graceMs = graceMsFor(this.windowSize, this.sampleRate);
    this.lpf = Biquad.lowpass(this.sampleRate / this.hopSize, VIBRATO_CUTOFF_HZ);
    this.output = {
      timestampMs: 0,
      active: false,
      inGrace: false,
      noteOnsetMs: null,
      displayAbsCents: null,
      scoringAbsCents: null,
      settling: false,
      justSettled: false,
    };
  }

  /**
   * Feed one frame. `voiced` is the gate decision (after noise, hum and drone
   * guards); `frequencyHz` is only read when voiced.
   */
  update(timestampMs: number, voiced: boolean, frequencyHz: number, hopSize: HopSize = this.hopSize): TrackedPitch {
    if (hopSize !== this.hopSize) this.reconfigureHop(hopSize);
    const out = this.output;
    out.timestampMs = timestampMs;
    out.justSettled = false;

    if (!voiced || !(frequencyHz > 0)) return this.dropout(timestampMs);

    const cents = hzToAbsCents(frequencyHz);
    if (!this.inNote) {
      this.startNote(timestampMs, cents);
    } else if (isOctaveJump(cents - this.refCents)) {
      // Suspected octave error: hold state until the new octave persists.
      if (this.pendingJumpStartMs < 0 || Math.abs(cents - this.pendingJumpCents) > OCTAVE_JUMP_TOLERANCE_CENTS) {
        this.pendingJumpStartMs = timestampMs;
        this.pendingJumpCents = cents;
      }
      if (timestampMs - this.pendingJumpStartMs < this.octaveConfirmMs) return this.dropout(timestampMs);
      // Confirmed: the singer really changed octave. Start a new note there.
      this.startNote(this.pendingJumpStartMs, cents);
    } else {
      this.pendingJumpStartMs = -1;
    }

    this.refCents = cents;
    this.lastAcceptedMs = timestampMs;

    // Display path: time-based median.
    this.pushMedian(timestampMs, cents);
    this.lastDisplay = this.median(timestampMs);

    // Scoring path.
    if (this.settling) {
      if (this.settleCount < this.settleT.length) {
        this.settleT[this.settleCount] = timestampMs;
        this.settleC[this.settleCount] = cents;
        this.settleCount++;
      }
      if (timestampMs - this.onsetMs >= SETTLE_MS) {
        const seed = this.trailingMean(timestampMs - SEED_MS);
        this.lpf.seedSteadyState(seed);
        this.settling = false;
        this.lastScoring = seed;
        out.justSettled = true;
      }
    } else {
      this.lastScoring = this.lpf.process(cents);
    }

    out.active = true;
    out.inGrace = false;
    out.noteOnsetMs = this.onsetMs;
    out.displayAbsCents = this.lastDisplay;
    out.scoringAbsCents = this.settling ? null : this.lastScoring;
    out.settling = this.settling;
    return out;
  }

  get currentHopSize(): HopSize {
    return this.hopSize;
  }

  reset(): void {
    this.endNote();
  }

  private dropout(timestampMs: number): TrackedPitch {
    const out = this.output;
    if (this.inNote && timestampMs - this.lastAcceptedMs <= this.graceMs) {
      // Bridge: freeze filter state and hold the last outputs.
      out.active = true;
      out.inGrace = true;
      out.noteOnsetMs = this.onsetMs;
      out.displayAbsCents = this.lastDisplay;
      out.scoringAbsCents = this.settling ? null : this.lastScoring;
      out.settling = this.settling;
      return out;
    }
    if (this.inNote) this.endNote();
    out.active = false;
    out.inGrace = false;
    out.noteOnsetMs = null;
    out.displayAbsCents = null;
    out.scoringAbsCents = null;
    out.settling = false;
    return out;
  }

  private startNote(timestampMs: number, cents: number): void {
    this.inNote = true;
    this.onsetMs = timestampMs;
    this.refCents = cents;
    this.pendingJumpStartMs = -1;
    this.medCount = 0;
    this.medNext = 0;
    this.settleCount = 0;
    this.settling = true;
    this.lastScoring = null;
    this.lpf.reset();
  }

  private endNote(): void {
    this.inNote = false;
    this.settling = false;
    this.pendingJumpStartMs = -1;
    this.medCount = 0;
    this.medNext = 0;
    this.settleCount = 0;
    this.lastDisplay = null;
    this.lastScoring = null;
    this.lpf.reset();
  }

  /** Recompute the control-rate filter for the new hop and re-seed it to its current output. */
  private reconfigureHop(hopSize: HopSize): void {
    this.hopSize = hopSize;
    this.lpf.setLowpass(this.sampleRate / hopSize, VIBRATO_CUTOFF_HZ);
    if (this.lastScoring !== null && !this.settling) this.lpf.seedSteadyState(this.lastScoring);
  }

  private pushMedian(t: number, c: number): void {
    this.medT[this.medNext] = t;
    this.medC[this.medNext] = c;
    this.medNext = (this.medNext + 1) % this.medT.length;
    if (this.medCount < this.medT.length) this.medCount++;
  }

  private median(now: number): number {
    const s = this.medScratch;
    let n = 0;
    for (let k = 0; k < this.medCount; k++) {
      if (now - this.medT[k] <= DISPLAY_MEDIAN_MS) {
        // insertion sort while collecting
        const v = this.medC[k];
        let j = n++;
        while (j > 0 && s[j - 1] > v) {
          s[j] = s[j - 1];
          j--;
        }
        s[j] = v;
      }
    }
    return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }

  private trailingMean(fromMs: number): number {
    let sum = 0;
    let n = 0;
    for (let k = 0; k < this.settleCount; k++) {
      if (this.settleT[k] > fromMs) {
        sum += this.settleC[k];
        n++;
      }
    }
    return n > 0 ? sum / n : this.settleC[this.settleCount - 1];
  }
}

export function isOctaveJump(deltaCents: number): boolean {
  const d = Math.abs(deltaCents);
  return Math.abs(d - 1200) <= OCTAVE_JUMP_TOLERANCE_CENTS || Math.abs(d - 2400) <= OCTAVE_JUMP_TOLERANCE_CENTS;
}
