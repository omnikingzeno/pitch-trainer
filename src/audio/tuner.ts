/**
 * Instrument tuner logic (Phase 3): turns the tracked pitch into "which note
 * are you nearest, and how many cents off". Works chromatically or against an
 * instrument's open strings, and can be locked to one string.
 *
 * The note shown only changes when another candidate is clearly closer
 * (SWITCH_MARGIN_CENTS), so a pitch sitting near a boundary does not make the
 * display flicker between two notes.
 */
import { absCentsToHz, hzToAbsCents, hzToMidi, midiToHz, noteNameToMidi, A4_HZ } from './pitchMath';
import type { PitchStatus } from './scoringEngine';
import type { TrackedPitch } from './pitchTracker';

/** Within this many cents counts as in tune (tighter than singing). */
export const TUNER_IN_TUNE_CENTS = 5;
/** Another note must be this much closer than the current one to take over. */
export const SWITCH_MARGIN_CENTS = 20;

export interface Instrument {
  label: string;
  /** Open strings in playing order; null = chromatic (any note). */
  strings: readonly string[] | null;
}

export const INSTRUMENTS = {
  chromatic: { label: 'Chromatic (any note)', strings: null },
  guitar: { label: 'Guitar', strings: ['E2', 'A2', 'D3', 'G3', 'B3', 'E4'] },
  bass: { label: 'Bass guitar', strings: ['E1', 'A1', 'D2', 'G2'] },
  ukulele: { label: 'Ukulele', strings: ['G4', 'C4', 'E4', 'A4'] },
  violin: { label: 'Violin', strings: ['G3', 'D4', 'A4', 'E5'] },
  viola: { label: 'Viola', strings: ['C3', 'G3', 'D4', 'A4'] },
  cello: { label: 'Cello', strings: ['C2', 'G2', 'D3', 'A3'] },
} as const satisfies Record<string, Instrument>;

export type InstrumentId = keyof typeof INSTRUMENTS;
export const isInstrumentId = (v: string): v is InstrumentId => Object.hasOwn(INSTRUMENTS, v);

/** MIDI numbers of an instrument's open strings, or null for chromatic. */
export function instrumentStrings(id: InstrumentId): number[] | null {
  const strings: readonly string[] | null = INSTRUMENTS[id].strings;
  return strings ? strings.map(noteNameToMidi) : null;
}

export interface TunerReading {
  status: Exclude<PitchStatus, 'settling'>;
  /** The note being tuned to. */
  targetMidi: number | null;
  targetHz: number | null;
  /** Steady (vibrato-smoothed once settled) measured frequency. */
  hz: number | null;
  /** Steady error from the target, cents (sign: + sharp). */
  cents: number | null;
  /** Fast-responding error for the needle, cents. */
  needleCents: number | null;
}

export const SILENT_READING: TunerReading = { status: 'silent', targetMidi: null, targetHz: null, hz: null, cents: null, needleCents: null };

export interface TunerOptions {
  a4Hz?: number;
  /** Candidate notes (MIDI); null = every semitone. */
  candidates?: readonly number[] | null;
  /** Tune to this note only, whatever is played. */
  locked?: number | null;
}

export class Tuner {
  private a4Hz = A4_HZ;
  private candidates: readonly number[] | null = null;
  private locked: number | null = null;
  private current: number | null = null;

  constructor(options: TunerOptions = {}) {
    this.configure(options);
  }

  configure(options: TunerOptions): void {
    if (options.a4Hz !== undefined) this.a4Hz = options.a4Hz;
    if (options.candidates !== undefined) {
      this.candidates = options.candidates;
      this.current = null;
    }
    if (options.locked !== undefined) this.locked = options.locked;
  }

  /** Pick the target for a (fractional) MIDI pitch, keeping the current one unless another is clearly closer. */
  chooseTarget(midi: number): number {
    if (this.locked !== null) return this.locked;
    const margin = SWITCH_MARGIN_CENTS / 100;
    let best: number;
    if (!this.candidates || this.candidates.length === 0) {
      best = Math.round(midi);
    } else {
      best = this.candidates[0];
      for (const c of this.candidates) if (Math.abs(midi - c) < Math.abs(midi - best)) best = c;
    }
    const cur = this.current;
    const curAllowed = cur !== null && (!this.candidates || this.candidates.includes(cur));
    if (curAllowed && cur !== best && Math.abs(midi - cur) - Math.abs(midi - best) < margin) best = cur;
    this.current = best;
    return best;
  }

  update(pitch: TrackedPitch): TunerReading {
    const steadyAbs = pitch.scoringAbsCents ?? pitch.displayAbsCents;
    if (!pitch.active || steadyAbs === null) return SILENT_READING;
    const hz = absCentsToHz(steadyAbs);
    const targetMidi = this.chooseTarget(hzToMidi(hz, this.a4Hz));
    const targetHz = midiToHz(targetMidi, this.a4Hz);
    const targetAbs = hzToAbsCents(targetHz);
    const cents = steadyAbs - targetAbs;
    const needleCents = pitch.displayAbsCents === null ? cents : pitch.displayAbsCents - targetAbs;
    const status = Math.abs(cents) <= TUNER_IN_TUNE_CENTS ? 'in-tune' : cents < 0 ? 'flat' : 'sharp';
    return { status, targetMidi, targetHz, hz, cents, needleCents };
  }

  reset(): void {
    this.current = null;
  }
}
