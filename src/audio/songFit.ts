/** Can this singer sing this song, and in which key would it suit them best? */
import { timePerNote, type NoteRange, type SungNote } from './songRange';
import { practiceNotes } from './vocalRange';

/** Suggestions move the music at most this far; with octaves that covers every key. */
export const MAX_SUGGESTED_SHIFT = 6;
/** Beyond this the music stops sounding natural. */
export const MAX_KEY_SHIFT = 12;

export interface OutsideNote {
  /** The note as this singer would sing it (in the shifted key and octave). */
  midi: number;
  tooHigh: boolean;
  ms: number;
  /** When it is first sung, for finding it in the song. Null if only the user says it is there. */
  firstMs: number | null;
}

export interface Fit {
  /** Semitones the music is moved. */
  shift: number;
  /** Semitones the singer moves relative to the recording: −12, 0 or 12. */
  octave: number;
  /** Notes beyond the singer's range, lowest first. */
  outside: OutsideNote[];
  /** Share (0–1) of the singing time outside the range, and inside it but near its ends. */
  outsideShare: number;
  strainShare: number;
}

// How the best key is chosen: reach every note first, then comfort, then
// staying close to the original.
const COST_OUTSIDE_SHARE = 100;
const COST_PER_OUTSIDE_NOTE = 1;
const COST_STRAIN_SHARE = 8;
const COST_PER_SEMITONE = 0.25;
const COST_OCTAVE = 4;

const cost = (f: Fit) =>
  f.outsideShare * COST_OUTSIDE_SHARE +
  f.outside.length * COST_PER_OUTSIDE_NOTE +
  f.strainShare * COST_STRAIN_SHARE +
  Math.abs(f.shift) * COST_PER_SEMITONE +
  (f.octave === 0 ? 0 : COST_OCTAVE);

const best = (fits: Fit[]) => fits.reduce((a, b) => (cost(b) < cost(a) - 1e-9 ? b : a));

function fitAt(notes: readonly SungNote[], song: NoteRange, singer: NoteRange, shift: number, octave: number): Fit {
  const time = timePerNote(notes.filter((n) => n.midi >= song.low && n.midi <= song.high));
  // The ends count even if the user corrected them to notes we did not hear.
  for (const end of [song.low, song.high]) if (!time.has(end)) time.set(end, 0);
  const comfort = practiceNotes(singer.low, singer.high);
  let total = 0;
  let strain = 0;
  let out = 0;
  const outside: OutsideNote[] = [];
  for (const [original, ms] of [...time].sort((a, b) => a[0] - b[0])) {
    const midi = original + shift + octave;
    total += ms;
    if (midi < singer.low || midi > singer.high) {
      out += ms;
      outside.push({ midi, tooHigh: midi > singer.high, ms, firstMs: (notes.find((n) => n.midi === original && !n.other) ?? notes.find((n) => n.midi === original))?.startMs ?? null });
    } else if (midi < comfort.low || midi > comfort.high) {
      strain += ms;
    }
  }
  return { shift, octave, outside, outsideShare: total ? out / total : 0, strainShare: total ? strain / total : 0 };
}

/** How the song fits with the music moved by `shift`, singing in whichever octave suits best. */
export function fitSong(notes: readonly SungNote[], song: NoteRange, singer: NoteRange, shift: number): Fit {
  return best([0, -12, 12].map((octave) => fitAt(notes, song, singer, shift, octave)));
}

/** The key that suits the singer best. */
export function suggestKey(notes: readonly SungNote[], song: NoteRange, singer: NoteRange): Fit {
  const fits: Fit[] = [];
  for (let d = 0; d <= MAX_SUGGESTED_SHIFT; d++) {
    fits.push(fitSong(notes, song, singer, d === 0 ? 0 : -d));
    if (d > 0) fits.push(fitSong(notes, song, singer, d));
  }
  return best(fits);
}

export type Verdict = 'yes' | 'tight' | 'almost' | 'no';

export function verdictOf(fit: Fit): Verdict {
  if (fit.outside.length === 0) return fit.strainShare > 0.25 ? 'tight' : 'yes';
  return fit.outsideShare <= 0.1 ? 'almost' : 'no';
}
