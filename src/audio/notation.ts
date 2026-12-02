/**
 * Note-name notations (Phase 3): Western letters, fixed-do solfège and Indian
 * sargam. Sargam is relative to a chosen Sa; its middle octave (madhya saptak)
 * starts at Sa in octave 4, with a dot below for the lower octave (mandra) and
 * a dot above for the upper one (taar).
 */
export type Notation = 'western' | 'solfege' | 'sargam';

export const NOTATIONS: readonly { id: Notation; label: string; example: string }[] = [
  { id: 'western', label: 'Western', example: 'C D E' },
  { id: 'solfege', label: 'Solfège (fixed do)', example: 'Do Re Mi' },
  { id: 'sargam', label: 'Indian sargam', example: 'Sa Re Ga' },
];

const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const LETTER_TO_SOLFEGE: Record<string, string> = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };

/** Short sargam names per semitone above Sa; komal = ♭, tivra Ma = ♯. */
export const SARGAM = ['Sa', 'Re♭', 'Re', 'Ga♭', 'Ga', 'Ma', 'Ma♯', 'Pa', 'Dha♭', 'Dha', 'Ni♭', 'Ni'] as const;
/** Full names, for screen readers and tooltips. */
export const SARGAM_LONG = ['Sa', 'komal Re', 'shuddha Re', 'komal Ga', 'shuddha Ga', 'shuddha Ma', 'tivra Ma', 'Pa', 'komal Dha', 'shuddha Dha', 'komal Ni', 'shuddha Ni'] as const;
const OCTAVE_NAMES: Record<number, string> = { [-2]: 'ati-mandra', [-1]: 'mandra', 0: '', 1: 'taar', 2: 'ati-taar' };

const DOT_BELOW = '̣';
const DOT_ABOVE = '̇';
const pc = (n: number) => ((n % 12) + 12) % 12;

export interface NoteFormat {
  notation: Notation;
  /** Pitch class of Sa (0 = C); used by sargam only. */
  saPc: number;
}

export const DEFAULT_FORMAT: NoteFormat = { notation: 'western', saPc: 0 };

/** Put octave dots on the first letter of a sargam name. */
function withOctaveDots(name: string, octave: number): string {
  if (octave === 0) return name;
  const mark = (octave < 0 ? DOT_BELOW : DOT_ABOVE).repeat(Math.min(2, Math.abs(octave)));
  return name[0] + mark + name.slice(1);
}

/** Sargam swara and octave (0 = madhya) of a MIDI note. */
export function sargamOf(midi: number, saPc: number): { index: number; octave: number } {
  const saMidi = 60 + pc(saPc); // Sa in octave 4 starts the madhya saptak
  const off = Math.round(midi) - saMidi;
  return { index: pc(off), octave: Math.floor(off / 12) };
}

/** A note name for display, e.g. "A3", "La3", "Ṗa". */
export function formatMidi(midi: number, f: NoteFormat = DEFAULT_FORMAT): string {
  const m = Math.round(midi);
  const octave = Math.floor(m / 12) - 1;
  switch (f.notation) {
    case 'western':
      return `${SHARP_NAMES[pc(m)]}${octave}`;
    case 'solfege':
      return `${solfegeOfLetterName(SHARP_NAMES[pc(m)])}${octave}`;
    case 'sargam': {
      const s = sargamOf(m, f.saPc);
      return withOctaveDots(SARGAM[s.index], s.octave);
    }
  }
}

/** Accessible long form, e.g. "A3", "La 3", "mandra Pa". */
export function formatMidiLong(midi: number, f: NoteFormat = DEFAULT_FORMAT): string {
  if (f.notation !== 'sargam') return formatMidi(midi, f);
  const s = sargamOf(midi, f.saPc);
  return [OCTAVE_NAMES[Math.max(-2, Math.min(2, s.octave))], SARGAM_LONG[s.index]].filter(Boolean).join(' ');
}

/** "C♯" → "Do♯"; "Bb" / "B♭" → "Si♭". Letters only, no octave. */
export function solfegeOfLetterName(name: string): string {
  const letter = name[0].toUpperCase();
  const accidental = name
    .slice(1)
    .replace(/#/g, '♯')
    .replace(/b/g, '♭');
  return (LETTER_TO_SOLFEGE[letter] ?? letter) + accidental;
}

/** A spelled pitch name without octave (from tonal), in the chosen notation. */
export function formatSpelled(name: string, f: NoteFormat = DEFAULT_FORMAT): string {
  const pretty = name.replace(/#/g, '♯').replace(/b/g, '♭');
  if (f.notation === 'solfege') return solfegeOfLetterName(name);
  return pretty;
}

/** Pitch-class name for pickers (e.g. "Sa = C♯" options). */
export function pitchClassName(p: number, notation: Notation): string {
  const name = SHARP_NAMES[pc(p)];
  return notation === 'solfege' ? solfegeOfLetterName(name) : name;
}
