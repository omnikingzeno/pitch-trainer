/**
 * Pure pitch & timing math. All guards and filters operate on continuous
 * absolute cents; octave folding happens last (see foldCents).
 */

export const A4_HZ = 440;
export const A4_MIDI = 69;

/** Supported singing range: E1 (≈41 Hz, deep bass) to C7 (≈2093 Hz, coloratura). */
export const VOICE_RANGE_LOW_MIDI = 28; // E1
export const VOICE_RANGE_HIGH_MIDI = 96; // C7

const NOTE_NAMES =['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/** Continuous absolute cents relative to A4: 1200 · log2(f / a4). */
export function hzToAbsCents(hz: number, a4Hz = A4_HZ): number {
  return 1200 * Math.log2(hz / a4Hz);
}

export function absCentsToHz(absCents: number, a4Hz = A4_HZ): number {
  return a4Hz * 2 ** (absCents / 1200);
}

export function midiToHz(midi: number, a4Hz = A4_HZ): number {
  return a4Hz * 2 ** ((midi - A4_MIDI) / 12);
}

export function hzToMidi(hz: number, a4Hz = A4_HZ): number {
  return A4_MIDI + 12 * Math.log2(hz / a4Hz);
}

/** Signed cents from `refHz` to `hz`. */
export function centsBetween(hz: number, refHz: number): number {
  return 1200 * Math.log2(hz / refHz);
}

/**
 * Fold a cent error into [-600, 600) so octave errors score as in-tune
 * (used only when Octave-Agnostic scoring is on, and only as the final step).
 */
export function foldCents(errorCents: number): number {
  return ((((errorCents + 600) % 1200) + 1200) % 1200) - 600;
}

export function midiToNoteName(midi: number): string {
  const m = Math.round(midi);
  const name = NOTE_NAMES[((m % 12) + 12) % 12];
  return `${name}${Math.floor(m / 12) - 1}`;
}

/** Parse names like "C4", "F#3", "Bb2" into MIDI numbers. */
export function noteNameToMidi(name: string): number {
  const match = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(name.trim());
  if (!match) throw new Error(`Invalid note name: ${name}`);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1].toUpperCase() as 'C'];
  const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
  return (Number(match[3]) + 1) * 12 + base + accidental;
}

export interface NearestNote {
  midi: number;
  name: string;
  /** Signed cents from the nearest equal-tempered note. */
  cents: number;
}

export function nearestNote(hz: number, a4Hz = A4_HZ): NearestNote {
  const exact = hzToMidi(hz, a4Hz);
  const midi = Math.round(exact);
  return { midi, name: midiToNoteName(midi), cents: (exact - midi) * 100 };
}

/** Analysis window duration in milliseconds. */
export function windowMs(windowSize: number, sampleRate: number): number {
  return (windowSize / sampleRate) * 1000;
}

/**
 * Window-derived octave-jump confirmation time: windowMs + 75 ms, rounded up.
 * ≈161 ms at 48 kHz and ≈168 ms at 44.1 kHz for a 4096-sample window,
 * independent of hop size.
 */
export function octaveConfirmMs(windowSize: number, sampleRate: number): number {
  return Math.ceil(windowMs(windowSize, sampleRate) + 75);
}

/** Hold grace period; always strictly longer than octaveConfirmMs. */
export function graceMs(windowSize: number, sampleRate: number): number {
  return Math.max(200, octaveConfirmMs(windowSize, sampleRate) + 40);
}

export function rmsToDbfs(rms: number): number {
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}
