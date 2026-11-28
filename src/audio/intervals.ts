/** Interval-quiz music logic (pure, testable). */
import { Interval } from 'tonal';
import { PIANO_HIGH_MIDI, PIANO_LOW_MIDI } from './audioPlayer';

export interface IntervalDef {
  semitones: number;
  /** tonal short name, e.g. "3M" */
  tonal: string;
  short: string;
  name: string;
}

const SHORT = ['P1', 'm2', 'M2', 'm3', 'M3', 'P4', 'TT', 'P5', 'm6', 'M6', 'm7', 'M7', 'P8'];
const NAMES = [
  'Unison',
  'Minor 2nd',
  'Major 2nd',
  'Minor 3rd',
  'Major 3rd',
  'Perfect 4th',
  'Tritone',
  'Perfect 5th',
  'Minor 6th',
  'Major 6th',
  'Minor 7th',
  'Major 7th',
  'Octave',
];

export const INTERVALS: readonly IntervalDef[] = Array.from({ length: 12 }, (_, i) => {
  const semitones = i + 1;
  return { semitones, tonal: Interval.fromSemitones(semitones), short: SHORT[semitones], name: NAMES[semitones] };
});

/** A friendly beginner set: clearly distinct intervals. */
export const BEGINNER_SET = [4, 5, 7, 12];

export type Direction = 'ascending' | 'descending' | 'harmonic';
export type DirectionSetting = Direction | 'mixed';

export interface IntervalQuestion {
  semitones: number;
  /** Lower note (MIDI). */
  low: number;
  high: number;
  direction: Direction;
}

/** Roots from C3 up to C5, so every interval up to an octave stays within the C3–C6 samples. */
export const ROOT_LOW_MIDI = PIANO_LOW_MIDI;
export const ROOT_HIGH_MIDI = PIANO_HIGH_MIDI - 12;

export function makeQuestion(
  enabled: readonly number[],
  direction: DirectionSetting,
  random: () => number = Math.random,
  previous?: IntervalQuestion,
): IntervalQuestion {
  if (enabled.length === 0) throw new Error('Select at least one interval');
  let semitones = enabled[Math.floor(random() * enabled.length)];
  // Avoid immediate repeats when there is a choice.
  if (previous && enabled.length > 1 && semitones === previous.semitones) {
    semitones = enabled[(enabled.indexOf(semitones) + 1) % enabled.length];
  }
  const maxRoot = Math.min(ROOT_HIGH_MIDI, PIANO_HIGH_MIDI - semitones);
  const low = ROOT_LOW_MIDI + Math.floor(random() * (maxRoot - ROOT_LOW_MIDI + 1));
  const dirs: Direction[] = ['ascending', 'descending', 'harmonic'];
  const dir = direction === 'mixed' ? dirs[Math.floor(random() * dirs.length)] : direction;
  return { semitones, low, high: low + semitones, direction: dir };
}

/** Notes in playback order (one array per onset). */
export function playbackOrder(q: IntervalQuestion): number[][] {
  if (q.direction === 'harmonic') return [[q.low, q.high]];
  return q.direction === 'ascending' ? [[q.low], [q.high]] : [[q.high], [q.low]];
}

export interface IntervalStats {
  attempts: number;
  correct: number;
}

export function recordAnswer(
  stats: Record<number, IntervalStats>,
  semitones: number,
  correct: boolean,
): Record<number, IntervalStats> {
  const prev = stats[semitones] ?? { attempts: 0, correct: 0 };
  return { ...stats, [semitones]: { attempts: prev.attempts + 1, correct: prev.correct + (correct ? 1 : 0) } };
}
