/**
 * Note-in-Key track (pure): establish a key with its tonic chord or an
 * I–IV–V–I cadence, then play one scale degree to identify.
 */
import { Key } from 'tonal';
import { PIANO_HIGH_MIDI, PIANO_LOW_MIDI } from './audioPlayer';
import { DEFAULT_FORMAT, SARGAM, SARGAM_LONG, formatSpelled, type NoteFormat } from './notation';

export type KeyMode = 'major' | 'minor';
export type Anchor = 'cadence' | 'tonic' | 'none';

export const SCALE_STEPS: Record<KeyMode, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
};

export interface DegreeDef {
  degree: number;
  /** "3", "♭3", … */
  label: string;
  /** Movable-do solfège (do-based minor). */
  solfege: string;
}

export const DEGREES: Record<KeyMode, readonly DegreeDef[]> = {
  major: [
    { degree: 1, label: '1', solfege: 'Do' },
    { degree: 2, label: '2', solfege: 'Re' },
    { degree: 3, label: '3', solfege: 'Mi' },
    { degree: 4, label: '4', solfege: 'Fa' },
    { degree: 5, label: '5', solfege: 'Sol' },
    { degree: 6, label: '6', solfege: 'La' },
    { degree: 7, label: '7', solfege: 'Ti' },
  ],
  minor: [
    { degree: 1, label: '1', solfege: 'Do' },
    { degree: 2, label: '2', solfege: 'Re' },
    { degree: 3, label: '♭3', solfege: 'Me' },
    { degree: 4, label: '4', solfege: 'Fa' },
    { degree: 5, label: '5', solfege: 'Sol' },
    { degree: 6, label: '♭6', solfege: 'Le' },
    { degree: 7, label: '♭7', solfege: 'Te' },
  ],
};

/** Conventional key-signature spelling for each tonic pitch class. */
const MAJOR_TONICS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_TONICS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];

export const pretty = (name: string): string => name.replace(/#/g, '♯').replace(/b/g, '♭');

export function tonicName(tonic: number, mode: KeyMode): string {
  return (mode === 'major' ? MAJOR_TONICS : MINOR_TONICS)[((tonic % 12) + 12) % 12];
}

/** Hindustani thaat with the same notes as each mode. */
export const THAAT: Record<KeyMode, string> = { major: 'Bilawal', minor: 'Asavari' };

/** "D major", "Re major" or, in sargam, "Bilawal, Sa = D". */
export function keyName(tonic: number, mode: KeyMode, f: NoteFormat = DEFAULT_FORMAT): string {
  const t = tonicName(tonic, mode);
  if (f.notation === 'sargam') return `${THAAT[mode]}, Sa = ${pretty(t)}`;
  return `${formatSpelled(t, f)} ${mode}`;
}

/** Answer-button syllable for a scale degree: movable-do, or sargam with Sa on the tonic. */
export function degreeSyllable(mode: KeyMode, degree: number, f: NoteFormat = DEFAULT_FORMAT): { short: string; long: string } {
  if (f.notation === 'sargam') {
    const step = SCALE_STEPS[mode][degree - 1];
    return { short: SARGAM[step], long: SARGAM_LONG[step] };
  }
  const d = DEGREES[mode][degree - 1];
  return { short: d.solfege, long: d.solfege };
}

/** Spelled scale (tonal), e.g. D major → D E F# G A B C#. */
export function spelledScale(tonic: number, mode: KeyMode): readonly string[] {
  const t = tonicName(tonic, mode);
  return mode === 'major' ? Key.majorKey(t).scale : Key.minorKey(t).natural.scale;
}

export interface KeyQuestion {
  tonic: number;
  mode: KeyMode;
  degree: number;
  /** Target note (MIDI). */
  target: number;
  /** Anchor chords in order (each a set of MIDI notes); empty for no anchor. */
  anchor: number[][];
}

/** Bass note for a chord built on `offset` semitones above the tonic: always C3–B3. */
function bass(tonic: number, offset: number): number {
  return PIANO_LOW_MIDI + ((((tonic + offset) % 12) + 12) % 12);
}

/** Triad pitch classes for a chord whose root is `offset` above the tonic. */
function triadPcs(tonic: number, offset: number, third: 3 | 4): number[] {
  return [0, third, 7].map((i) => (tonic + offset + i) % 12);
}

/** All close voicings of three pitch classes with every note in [lo, hi]. */
function voicings(pcs: readonly number[], lo: number, hi: number): number[][] {
  const out: number[][] = [];
  for (let base = lo; base <= hi; base++) {
    if (!pcs.includes(base % 12)) continue;
    // Close position starting on `base`: the other tones are the next occurrences above it.
    const notes = [base];
    for (const pc of pcs) {
      if (pc === base % 12) continue;
      notes.push(base + ((pc - (base % 12) + 12) % 12));
    }
    notes.sort((a, b) => a - b);
    if (notes[2] <= hi) out.push(notes);
  }
  return out;
}

const movement = (a: readonly number[], b: readonly number[]) => a.reduce((s, n, i) => s + Math.abs(n - b[i]), 0);

/**
 * Anchor chords with simple voice leading: bass in C3–B3, right-hand triads in
 * C4–C6 each chosen to move as little as possible from the previous one.
 * Minor keys use the harmonic-minor V (raised 7th) as a cadence normally does.
 */
export function anchorChords(tonic: number, mode: KeyMode, anchor: Anchor): number[][] {
  if (anchor === 'none') return [];
  const t3 = mode === 'major' ? 4 : 3;
  const tonicPcs = triadPcs(tonic, 0, t3);
  const lo = PIANO_LOW_MIDI + 12;
  const hi = PIANO_HIGH_MIDI;
  // Start the tonic triad around C4–B4 in root position.
  const first = voicings(tonicPcs, lo, hi).find((v) => v[0] % 12 === tonic % 12)!;
  const I = [bass(tonic, 0), ...first];
  if (anchor === 'tonic') return [I];

  const progression: [number, number[]][] = [
    [5, triadPcs(tonic, 5, t3)], // IV / iv
    [7, triadPcs(tonic, 7, 4)], // V (major in both modes)
    [0, tonicPcs], // I / i
  ];
  const chords = [I];
  let prev = first;
  for (const [offset, pcs] of progression) {
    const options = voicings(pcs, lo, hi);
    const best = options.reduce((a, b) => (movement(b, prev) < movement(a, prev) ? b : a));
    chords.push([bass(tonic, offset), ...best]);
    prev = best;
  }
  return chords;
}

export function makeKeyQuestion(
  opts: { tonic: number | 'random'; mode: KeyMode; anchor: Anchor; degrees: readonly number[] },
  random: () => number = Math.random,
  previous?: KeyQuestion,
): KeyQuestion {
  const pool = opts.degrees.filter((d) => d >= 1 && d <= 7);
  if (pool.length === 0) throw new Error('Select at least one scale degree');
  const tonic = opts.tonic === 'random' ? Math.floor(random() * 12) : opts.tonic;
  let degree = pool[Math.floor(random() * pool.length)];
  if (previous && pool.length > 1 && degree === previous.degree && previous.tonic === tonic) {
    degree = pool[(pool.indexOf(degree) + 1) % pool.length];
  }
  // Target in either of two octaves above the C3–B3 tonic: always ≤ B5.
  const octave = random() < 0.5 ? 0 : 12;
  const target = PIANO_LOW_MIDI + (tonic % 12) + octave + SCALE_STEPS[opts.mode][degree - 1];
  return { tonic, mode: opts.mode, degree, target, anchor: anchorChords(tonic, opts.mode, opts.anchor) };
}

/** The same key and octave, a different degree (for "tap to hear"). */
export function asDegree(q: KeyQuestion, degree: number): KeyQuestion {
  const base = q.target - SCALE_STEPS[q.mode][q.degree - 1];
  return { ...q, degree, target: base + SCALE_STEPS[q.mode][degree - 1] };
}

export function progressKey(mode: KeyMode, degree: number): string {
  return `${mode}:${degree}`;
}
