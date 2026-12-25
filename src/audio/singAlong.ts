/** Compares someone singing along with the notes of the song. */
import type { SungNote } from './songRange';

/** Within half a semitone counts as the right note. */
export const IN_TUNE_SEMITONES = 0.5;
/** Nobody starts and ends every note exactly with the original singer. */
const TIMING_SLACK_MS = 150;
/** Frames of singing (about 1.5 s) from which to tell which octave someone sings in. */
const OCTAVE_FRAMES = 140;

/** Index of the first value that is at least `x`, in ascending values. */
export function firstAtLeast<T>(items: readonly T[], x: number, valueOf: (item: T) => number): number {
  let from = 0;
  let to = items.length;
  while (from < to) {
    const mid = (from + to) >> 1;
    if (valueOf(items[mid]) < x) from = mid + 1;
    else to = mid;
  }
  return from;
}

/** The lead singer's note at this time, or null between notes. */
export function noteAt(notes: readonly SungNote[], ms: number): SungNote | null {
  for (let i = firstAtLeast(notes, ms, (n) => n.endMs); i < notes.length && notes[i].startMs <= ms; i++) {
    if (!notes[i].other) return notes[i];
  }
  return null;
}

/** Whether singing `midi` (in the song's original key) at this time matches the song. Null where the song has no note. */
export function matchesSong(notes: readonly SungNote[], ms: number, midi: number): boolean | null {
  let any = false;
  for (let i = firstAtLeast(notes, ms - TIMING_SLACK_MS, (n) => n.endMs); i < notes.length && notes[i].startMs <= ms + TIMING_SLACK_MS; i++) {
    if (notes[i].other) continue;
    if (Math.abs(notes[i].midi - midi) <= IN_TUNE_SEMITONES) return true;
    any = true;
  }
  return any ? false : null;
}

/**
 * What someone sang, by time in the song. Many people sing a song an octave
 * above or below the original, so their voice is moved to the song's octave.
 */
export class VoiceTrail {
  /** In song order. */
  readonly points: { ms: number; midi: number }[] = [];
  /** Semitones from where they sing to the song's octave: a multiple of 12. */
  octave = 0;
  private recent: number[] = [];

  /** Move a sung pitch to the song's octave, given the note the song has there (in the same key), if any. */
  place(midi: number, expected: number | null): number {
    if (expected !== null) {
      this.recent.push(expected - midi);
      if (this.recent.length > OCTAVE_FRAMES) this.recent.shift();
      const sorted = [...this.recent].sort((a, b) => a - b);
      this.octave = 12 * Math.round(sorted[sorted.length >> 1] / 12);
    }
    return midi + this.octave;
  }

  /** Add a placed pitch. Going back in the song replaces what was sung from there on. */
  add(ms: number, midi: number): void {
    if (this.points.length > 0 && ms <= this.points.at(-1)!.ms) this.points.length = firstAtLeast(this.points, ms, (p) => p.ms);
    this.points.push({ ms, midi });
  }
}
