/**
 * Web MIDI answering for Mode 1 (Phase 3): pure parsing, gesture grouping and
 * answer resolution, kept apart from the browser API so it is unit-testable.
 */
import { CHORD_QUALITIES } from './chords';
import { SCALE_STEPS, type KeyMode } from './noteInKey';

export interface MidiNote {
  type: 'on' | 'off';
  note: number;
  velocity: number;
}

/** Note-on / note-off on any channel; note-on with velocity 0 is a note-off. */
export function parseMidiMessage(data: ArrayLike<number>): MidiNote | null {
  if (data.length < 3) return null;
  const kind = data[0] & 0xf0;
  const note = data[1] & 0x7f;
  const velocity = data[2] & 0x7f;
  if (kind === 0x90) return { type: velocity > 0 ? 'on' : 'off', note, velocity };
  if (kind === 0x80) return { type: 'off', note, velocity };
  return null;
}

/**
 * How many notes make one answer:
 *  - 'one':     the first note
 *  - 'two':     two different notes (an interval, melodic or together)
 *  - 'cluster': every note pressed within CLUSTER_MS of the first (a chord)
 */
export type GestureRule = 'one' | 'two' | 'cluster';

export const CLUSTER_MS = 300;
/** Two notes further apart than this start over. */
export const TWO_NOTE_MAX_GAP_MS = 2500;

/** Groups note-ons into answer gestures. Time is passed in, so it is deterministic. */
export class MidiGestures {
  private notes: { note: number; t: number }[] = [];

  constructor(
    private readonly rule: GestureRule,
    private readonly onGesture: (notes: number[]) => void,
  ) {}

  noteOn(note: number, t: number): void {
    if (this.rule === 'one') {
      this.onGesture([note]);
      return;
    }
    if (this.rule === 'two') {
      const prev = this.notes[0];
      if (prev && (t - prev.t > TWO_NOTE_MAX_GAP_MS || note === prev.note)) this.notes = [];
      this.notes.push({ note, t });
      if (this.notes.length === 2) this.emit();
      return;
    }
    // cluster
    if (this.notes.length && t - this.notes[0].t > CLUSTER_MS) this.flush(t);
    this.notes.push({ note, t });
  }

  /** For 'cluster': emit once CLUSTER_MS has passed since the first note. */
  flush(now: number): void {
    if (this.rule === 'cluster' && this.notes.length && now - this.notes[0].t >= CLUSTER_MS) this.emit();
  }

  /** Time the pending cluster is due, or null. */
  get dueAt(): number | null {
    return this.rule === 'cluster' && this.notes.length ? this.notes[0].t + CLUSTER_MS : null;
  }

  reset(): void {
    this.notes = [];
  }

  private emit(): void {
    const notes = this.notes.map((n) => n.note);
    this.notes = [];
    this.onGesture(notes);
  }
}

const pc = (n: number) => ((n % 12) + 12) % 12;

/** Interval answer ("1"–"12") from two notes; compound intervals fold to ≤ an octave. */
export function intervalFromNotes(notes: readonly number[]): string | null {
  if (notes.length < 2) return null;
  const d = Math.abs(notes[1] - notes[0]);
  if (d === 0) return null;
  return String(((d - 1) % 12) + 1);
}

/** Scale-degree answer ("1"–"7") for a note in a key, or null if not in the scale. */
export function degreeFromNote(note: number, tonic: number, mode: KeyMode): string | null {
  const i = SCALE_STEPS[mode].indexOf(pc(note - tonic));
  return i < 0 ? null : String(i + 1);
}

/** Chord quality id for any voicing or inversion of the played notes, or null. */
export function chordFromNotes(notes: readonly number[], allowed?: readonly string[]): string | null {
  const pcs = [...new Set(notes.map(pc))];
  if (pcs.length < 3) return null;
  for (const q of CHORD_QUALITIES) {
    if (allowed && !allowed.includes(q.id)) continue;
    if (q.intervals.length !== pcs.length) continue;
    // Try every played pitch class as the root.
    for (const root of pcs) {
      const rel = pcs.map((p) => pc(p - root)).sort((a, b) => a - b);
      if (rel.every((r, i) => r === q.intervals[i])) return q.id;
    }
  }
  return null;
}
