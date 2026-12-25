/**
 * Vocal range finder logic: which notes has the singer really held?
 *
 * A note counts only when the vibrato-smoothed pitch stays put for
 * RANGE_HOLD_MS after the tracker has settled (about 1.2 s of singing in all),
 * so squeaks, croaks, slides and passing notes never extend the range.
 */
import { absCentsToHz, hzToMidi, noteNameToMidi, A4_HZ } from './pitchMath';
import type { TrackedPitch } from './pitchTracker';

/** Steady time needed after the tracker's 400 ms settle. */
export const RANGE_HOLD_MS = 800;
/** The smoothed pitch may move this much (highest − lowest) within a hold. */
export const RANGE_SPREAD_SEMITONES = 0.7;

export interface RangeReading {
  /** Nearest note being sung now (MIDI); null when silent. */
  liveMidi: number | null;
  /** 0–1: how far the current hold is towards counting. */
  progress: number;
  /** Set on the one frame where a new note is added. */
  added: number | null;
}

export const SILENT_RANGE_READING: RangeReading = { liveMidi: null, progress: 0, added: null };

export class RangeFinder {
  a4Hz: number;
  /** Notes held so far, in the order they were sung. */
  private readonly held: number[] = [];
  private startMs = -1;
  private min = 0;
  private max = 0;
  private sum = 0;
  private count = 0;

  constructor(a4Hz = A4_HZ) {
    this.a4Hz = a4Hz;
  }

  get notes(): readonly number[] {
    return this.held;
  }

  get low(): number | null {
    return this.held.length ? Math.min(...this.held) : null;
  }

  get high(): number | null {
    return this.held.length ? Math.max(...this.held) : null;
  }

  update(pitch: TrackedPitch): RangeReading {
    if (!pitch.active || pitch.displayAbsCents === null) {
      this.startMs = -1;
      return SILENT_RANGE_READING;
    }
    const steady = pitch.scoringAbsCents;
    const midi = hzToMidi(absCentsToHz(steady ?? pitch.displayAbsCents), this.a4Hz);
    const liveMidi = Math.round(midi);
    if (steady === null) {
      this.startMs = -1;
      return { liveMidi, progress: 0, added: null };
    }

    const t = pitch.timestampMs;
    if (this.startMs < 0 || Math.max(this.max, midi) - Math.min(this.min, midi) > RANGE_SPREAD_SEMITONES) {
      this.startMs = t;
      this.min = this.max = midi;
      this.sum = this.count = 0;
    }
    this.min = Math.min(this.min, midi);
    this.max = Math.max(this.max, midi);
    const elapsed = t - this.startMs;
    // Name the note from the second half only: the first may still be gliding in.
    if (elapsed >= RANGE_HOLD_MS / 2) {
      this.sum += midi;
      this.count++;
    }

    let added: number | null = null;
    if (elapsed >= RANGE_HOLD_MS) {
      const note = Math.round(this.sum / this.count);
      if (!this.held.includes(note)) {
        this.held.push(note);
        added = note;
      }
    }
    return { liveMidi, progress: Math.min(1, elapsed / RANGE_HOLD_MS), added };
  }

  /** Take back the latest note (a cough, someone else's voice, a wrong octave). */
  undo(): number | null {
    this.startMs = -1;
    return this.held.pop() ?? null;
  }

  reset(): void {
    this.held.length = 0;
    this.startMs = -1;
  }
}

// ---------------------------------------------------------------------------
// Voice types
// ---------------------------------------------------------------------------

export const VOICE_TYPES = {
  bass: { label: 'Bass', low: 'E2', high: 'E4' },
  baritone: { label: 'Baritone', low: 'A2', high: 'A4' },
  tenor: { label: 'Tenor', low: 'C3', high: 'C5' },
  alto: { label: 'Alto', low: 'F3', high: 'F5' },
  mezzo: { label: 'Mezzo-soprano', low: 'A3', high: 'A5' },
  soprano: { label: 'Soprano', low: 'C4', high: 'C6' },
} as const;

export type VoiceType = keyof typeof VOICE_TYPES;
export const isVoiceType = (v: string): v is VoiceType => Object.hasOwn(VOICE_TYPES, v);

/** A range narrower than this says too little to compare with a voice type. */
export const MIN_SPAN_FOR_VOICE_TYPE = 12;

/**
 * The voice type (or two, when it is nearly a tie) whose usual range is centred
 * closest to this one. A rough guide only: real voice typing also depends on
 * tone and on where the voice is comfortable.
 */
export function closestVoiceTypes(low: number, high: number): VoiceType[] {
  if (high - low < MIN_SPAN_FOR_VOICE_TYPE) return [];
  const centre = (low + high) / 2;
  const ranked = (Object.keys(VOICE_TYPES) as VoiceType[])
    .map((id) => {
      const v = VOICE_TYPES[id];
      return { id, d: Math.abs(centre - (noteNameToMidi(v.low) + noteNameToMidi(v.high)) / 2) };
    })
    .sort((a, b) => a.d - b.d);
  return ranked[1].d - ranked[0].d <= 1 ? [ranked[0].id, ranked[1].id] : [ranked[0].id];
}

/** "1 octave and 7 semitones" */
export function formatSpan(semitones: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  const octaves = Math.floor(semitones / 12);
  const rest = semitones % 12;
  if (!octaves) return plural(rest, 'semitone');
  return rest ? `${plural(octaves, 'octave')} and ${plural(rest, 'semitone')}` : plural(octaves, 'octave');
}

// ---------------------------------------------------------------------------
// Practice notes
// ---------------------------------------------------------------------------

/** Notes to practise within a range, staying off the extremes (more so at the top). */
export function practiceNotes(low: number, high: number): { low: number; high: number } {
  const lo = low + 2;
  const hi = high - 4;
  if (lo <= hi) return { low: lo, high: hi };
  const mid = Math.round((low + high) / 2);
  return { low: mid, high: mid };
}
