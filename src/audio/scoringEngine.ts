/**
 * Hold-the-note scoring: target error (octave folding applied last),
 * Flat / In Tune / Sharp status and the hold timer with retroactive credit.
 */
import { foldCents } from './pitchMath';
import type { TrackedPitch } from './pitchTracker';

export type ToleranceTier = 'beginner' | 'standard' | 'pro';

export const TOLERANCE_CENTS: Record<ToleranceTier, number> = {
  beginner: 30,
  standard: 20,
  pro: 10,
};

export type PitchStatus = 'silent' | 'settling' | 'flat' | 'in-tune' | 'sharp';

export interface HoldScorerOptions {
  targetAbsCents: number;
  tolerance?: ToleranceTier;
  /** Score any octave of the target as correct (fold errors into ±600¢). */
  octaveAgnostic?: boolean;
  /** Score the instantaneous (median) pitch instead of the vibrato-centred one. */
  strict?: boolean;
}

export interface ScoreState {
  status: PitchStatus;
  /** Error of the responsive display pitch, for the needle (folded if octave-agnostic). */
  displayErrorCents: number | null;
  /** Error of the pitch being scored. */
  scoreErrorCents: number | null;
  holdMs: number;
  bestHoldMs: number;
}

export class HoldScorer {
  readonly state: ScoreState = {
    status: 'silent',
    displayErrorCents: null,
    scoreErrorCents: null,
    holdMs: 0,
    bestHoldMs: 0,
  };

  private targetAbsCents: number;
  private toleranceCents: number;
  private octaveAgnostic: boolean;
  private strict: boolean;
  private lastMs: number | null = null;

  constructor(options: HoldScorerOptions) {
    this.targetAbsCents = options.targetAbsCents;
    this.toleranceCents = TOLERANCE_CENTS[options.tolerance ?? 'standard'];
    this.octaveAgnostic = options.octaveAgnostic ?? true;
    this.strict = options.strict ?? false;
  }

  configure(options: Partial<HoldScorerOptions>): void {
    if (options.targetAbsCents !== undefined) this.targetAbsCents = options.targetAbsCents;
    if (options.tolerance !== undefined) this.toleranceCents = TOLERANCE_CENTS[options.tolerance];
    if (options.octaveAgnostic !== undefined) this.octaveAgnostic = options.octaveAgnostic;
    if (options.strict !== undefined) this.strict = options.strict;
    this.resetStreak();
  }

  get tolerance(): number {
    return this.toleranceCents;
  }

  resetStreak(): void {
    this.state.holdMs = 0;
    this.lastMs = null;
  }

  resetBest(): void {
    this.state.bestHoldMs = 0;
  }

  update(p: TrackedPitch): ScoreState {
    const s = this.state;
    const now = p.timestampMs;
    const dt = this.lastMs === null ? 0 : Math.max(0, now - this.lastMs);
    this.lastMs = now;

    s.displayErrorCents = p.displayAbsCents === null ? null : this.error(p.displayAbsCents);

    if (!p.active) {
      s.status = 'silent';
      s.scoreErrorCents = null;
      s.holdMs = 0;
      return s;
    }

    // Grace dropout: freeze the timer (no credit, no reset).
    if (p.inGrace) return s;

    const scored = this.strict ? p.displayAbsCents : p.scoringAbsCents;
    if (scored === null) {
      s.status = 'settling';
      s.scoreErrorCents = null;
      s.holdMs = 0;
      return s;
    }

    const err = this.error(scored);
    s.scoreErrorCents = err;
    const tol = this.toleranceCents;
    s.status = err < -tol ? 'flat' : err > tol ? 'sharp' : 'in-tune';

    if (s.status === 'in-tune') {
      if (!this.strict && p.justSettled && p.noteOnsetMs !== null) {
        // Retroactive credit: the settle window counts from note onset.
        s.holdMs = now - p.noteOnsetMs;
      } else {
        s.holdMs += dt;
      }
    } else {
      s.holdMs = 0;
    }
    if (s.holdMs > s.bestHoldMs) s.bestHoldMs = s.holdMs;
    return s;
  }

  private error(absCents: number): number {
    const e = absCents - this.targetAbsCents;
    return this.octaveAgnostic ? foldCents(e) : e;
  }
}
