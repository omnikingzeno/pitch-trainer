/** Chord Quality track: chord definitions, voicing and question generation (pure). */
import { PIANO_HIGH_MIDI, PIANO_LOW_MIDI } from './audioPlayer';

export interface ChordQuality {
  id: string;
  /** Short symbol shown on the answer button, e.g. "m7". */
  symbol: string;
  name: string;
  /** Semitones above the root, root first. */
  intervals: readonly number[];
}

export const CHORD_QUALITIES: readonly ChordQuality[] = [
  { id: 'maj', symbol: 'M', name: 'Major', intervals: [0, 4, 7] },
  { id: 'min', symbol: 'm', name: 'Minor', intervals: [0, 3, 7] },
  { id: 'dim', symbol: '°', name: 'Diminished', intervals: [0, 3, 6] },
  { id: 'aug', symbol: '+', name: 'Augmented', intervals: [0, 4, 8] },
  { id: 'dom7', symbol: '7', name: 'Dominant 7th', intervals: [0, 4, 7, 10] },
  { id: 'maj7', symbol: 'M7', name: 'Major 7th', intervals: [0, 4, 7, 11] },
  { id: 'min7', symbol: 'm7', name: 'Minor 7th', intervals: [0, 3, 7, 10] },
  { id: 'hdim7', symbol: 'ø7', name: 'Half-diminished 7th', intervals: [0, 3, 6, 10] },
  { id: 'dim7', symbol: '°7', name: 'Diminished 7th', intervals: [0, 3, 6, 9] },
];

export const CHORD_BY_ID: ReadonlyMap<string, ChordQuality> = new Map(CHORD_QUALITIES.map((c) => [c.id, c]));

export const INVERSION_NAMES = ['root position', '1st inversion', '2nd inversion', '3rd inversion'];

export interface ChordQuestion {
  quality: string;
  /** Root (MIDI) of the chord before inversion. */
  root: number;
  inversion: number;
  /** Sounding notes, low to high. */
  notes: number[];
}

/**
 * Close-position voicing: rotate the lowest `inversion` chord tones up an
 * octave. The result is sorted low → high.
 */
export function voiceChord(root: number, intervals: readonly number[], inversion = 0): number[] {
  const tones = intervals.map((i) => root + i);
  for (let k = 0; k < inversion; k++) tones.push(tones.shift()! + 12);
  return tones.sort((a, b) => a - b);
}

/** Root positions (MIDI) whose voicing stays inside the sampled C3–C6 piano range. */
export function validRoots(intervals: readonly number[], inversion: number): number[] {
  const out: number[] = [];
  for (let root = PIANO_LOW_MIDI; root <= PIANO_HIGH_MIDI; root++) {
    const notes = voiceChord(root, intervals, inversion);
    if (notes[0] >= PIANO_LOW_MIDI && notes[notes.length - 1] <= PIANO_HIGH_MIDI) out.push(root);
  }
  return out;
}

export function makeChordQuestion(
  enabled: readonly string[],
  inversions: boolean,
  random: () => number = Math.random,
  previous?: ChordQuestion,
): ChordQuestion {
  const pool = enabled.filter((id) => CHORD_BY_ID.has(id));
  if (pool.length === 0) throw new Error('Select at least one chord quality');
  let quality = pool[Math.floor(random() * pool.length)];
  if (previous && pool.length > 1 && quality === previous.quality) quality = pool[(pool.indexOf(quality) + 1) % pool.length];
  const def = CHORD_BY_ID.get(quality)!;
  const inversion = inversions ? Math.floor(random() * def.intervals.length) : 0;
  // Keep the chord in the warm middle of the piano: lowest note C3–C5.
  const roots = validRoots(def.intervals, inversion).filter((r) => voiceChord(r, def.intervals, inversion)[0] <= PIANO_LOW_MIDI + 24);
  const root = roots[Math.floor(random() * roots.length)];
  return { quality, root, inversion, notes: voiceChord(root, def.intervals, inversion) };
}

/** Re-voice the same root and inversion as another quality (for "tap to hear"). */
export function asQuality(q: ChordQuestion, quality: string): ChordQuestion {
  const def = CHORD_BY_ID.get(quality);
  if (!def) return q;
  const inversion = Math.min(q.inversion, def.intervals.length - 1);
  let root = q.root;
  const roots = validRoots(def.intervals, inversion);
  if (!roots.includes(root)) root = roots.reduce((best, r) => (Math.abs(r - q.root) < Math.abs(best - q.root) ? r : best), roots[0]);
  return { quality, root, inversion, notes: voiceChord(root, def.intervals, inversion) };
}
