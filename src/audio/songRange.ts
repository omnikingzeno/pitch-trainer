/** Which notes a song's (already separated) voice sings, and how wide its range is. */
import { DspCore, type DspFrame, type HopSize } from './dspCore';
import { VOICED_MAX_HZ, VOICED_MIN_HZ } from './noiseTracker';
import { absCentsToHz, hzToMidi } from './pitchMath';
import { PitchTracker } from './pitchTracker';

export interface SungNote {
  startMs: number;
  endMs: number;
  midi: number;
  /** Probably a backing singer or an instrument, so it does not count towards the range. */
  other?: true;
}

/** Raise this when notes are found differently, so that saved songs are checked again. */
export const NOTES_VERSION = 3;

export interface Melody {
  notes: SungNote[];
  /** How far the song is tuned from A4 = 440 Hz, in semitones (−0.5 to 0.5). */
  tuning: number;
}

export interface NoteRange {
  low: number;
  high: number;
}

/** Shorter events are slides, consonants and leftovers of the instruments. */
export const MIN_NOTE_MS = 150;
/** How far the pitch may stray from a note's average (vibrato) before it is a new note. */
const NOTE_SPREAD_SEMITONES = 0.8;
/** Bridge gaps up to this long inside one note. */
const MAX_GAP_MS = 60;
const CHUNK = 4096;

/** Follow the melody of a voice recording, given as interleaved 16-bit stereo. */
export function findMelody(voice: Int16Array, sampleRate: number, onProgress: (fraction: number) => void = () => {}): Melody {
  const core = new DspCore({ sampleRate });
  const frames: VoiceFrame[] = [];
  const length = voice.length / 2;
  let reported = 0;
  for (let at = 0; at < length; at += CHUNK) {
    const mono = new Float32Array(Math.min(CHUNK, length - at));
    for (let i = 0; i < mono.length; i++) mono[i] = (voice[2 * (at + i)] + voice[2 * (at + i) + 1]) / (2 * 32767);
    core.process(mono, at, ({ timestampMs, windowMs, hopSize, frequencyHz, clarity, rms }) =>
      frames.push({ timestampMs, windowMs, hopSize, frequencyHz, clarity, rms }),
    );
    if (at / length - reported >= 0.02) onProgress((reported = at / length));
  }
  const { notes, tuning } = groupNotes(pitchCurve(frames, sampleRate));
  return { notes: markOthers(notes, notes.map((n) => soundOf(n, voice, sampleRate))), tuning };
}

interface NoteSound {
  /** Level in the middle of the stereo image, in dB. */
  db: number;
  /** How much of it is spread to the sides, in dB: high for doubled backing singers. */
  widthDb: number;
}

function soundOf(note: SungNote, voice: Int16Array, sampleRate: number): NoteSound {
  const from = Math.max(0, Math.round((note.startMs / 1000) * sampleRate));
  const to = Math.min(voice.length / 2, Math.round((note.endMs / 1000) * sampleRate));
  let mid = 1e-12;
  let side = 1e-12;
  for (let i = from; i < to; i++) {
    const left = voice[2 * i] / 32767;
    const right = voice[2 * i + 1] / 32767;
    mid += ((left + right) / 2) ** 2;
    side += ((left - right) / 2) ** 2;
  }
  return { db: 10 * Math.log10(mid / Math.max(1, to - from)), widthDb: 10 * Math.log10(side / mid) };
}

/** Notes this much quieter, or wider in stereo, than the lead singer may be someone else. */
const QUIETER_DB = 6;
const WIDER_DB = 6;
/** Below this width a voice counts as being in the middle. */
const CENTRED_DB = -15;
/** Notes this close to the lead's range are trusted however they sound. */
const TRUSTED_SEMITONES = 2;
/** The lead's level is judged from this much singing around a note, so soft verses still count. */
const NEARBY_MS = 10_000;
const MIN_NEARBY_MS = 1000;

/**
 * Backing singers and leaked instruments follow the same tune as the lead for
 * the most part, so only notes that would widen the range matter. Those must
 * sound like the lead singer: about as loud, and in the middle.
 */
export function markOthers(notes: readonly SungNote[], sounds: readonly NoteSound[]): SungNote[] {
  const all = notes.map((note, i) => ({ note, ...sounds[i] }));
  const usualDb = median(all, (n) => n.db);
  const maxWidth = Math.max(CENTRED_DB, median(all, (n) => n.widthDb)) + WIDER_DB;
  const range = songRange(all.filter((n) => n.db >= usualDb - QUIETER_DB && n.widthDb <= maxWidth).map((n) => n.note));
  if (!range) return [...notes];
  const trusted = ({ note }: { note: SungNote }) => note.midi >= range.low - TRUSTED_SEMITONES && note.midi <= range.high + TRUSTED_SEMITONES;
  const lead = all.filter((n) => trusted(n) && n.widthDb <= maxWidth);
  return all.map((n) => {
    if (trusted(n)) return n.note;
    const near = lead.filter((l) => l.note.startMs < n.note.endMs + NEARBY_MS && l.note.endMs > n.note.startMs - NEARBY_MS);
    const enough = near.reduce((ms, l) => ms + l.note.endMs - l.note.startMs, 0) >= MIN_NEARBY_MS;
    const leadDb = enough ? Math.min(usualDb, median(near, (l) => l.db)) : usualDb;
    return n.db >= leadDb - QUIETER_DB && n.widthDb <= maxWidth ? n.note : { ...n.note, other: true };
  });
}

/** Median over singing time. */
function median<T extends { note: SungNote }>(items: readonly T[], valueOf: (item: T) => number): number {
  const sorted = [...items].sort((a, b) => valueOf(a) - valueOf(b));
  const ms = (n: T) => n.note.endMs - n.note.startMs;
  let left = sorted.reduce((sum, n) => sum + ms(n), 0) / 2;
  for (const n of sorted) if ((left -= ms(n)) <= 0) return valueOf(n);
  return 0;
}

export type VoiceFrame = Pick<DspFrame, 'timestampMs' | 'windowMs' | 'hopSize' | 'frequencyHz' | 'clarity' | 'rms'>;

/**
 * The live meter only starts a note on a very clean pitch, so that it never
 * flickers; deep or rough notes often miss that bar. A finished recording can
 * be judged as a whole instead: accept less clean frames, as long as they are
 * not far quieter than the singer usually is.
 */
const MIN_CLARITY = 0.8;
const MAX_BELOW_USUAL_DB = 25;

export function pitchCurve(frames: readonly VoiceFrame[], sampleRate: number): { t: number; midi: number }[] {
  const levels = frames.map((f) => f.rms).sort((a, b) => a - b);
  const usual = levels[Math.floor(levels.length * 0.9)] ?? 0;
  const minRms = Math.max(1e-4, usual * 10 ** (-MAX_BELOW_USUAL_DB / 20));
  // Smooths the curve and rejects brief octave errors.
  const tracker = new PitchTracker({ sampleRate });
  const points: { t: number; midi: number }[] = [];
  for (const f of frames) {
    const inRange = f.frequencyHz >= VOICED_MIN_HZ && f.frequencyHz <= VOICED_MAX_HZ;
    const pitch = tracker.update(f.timestampMs, inRange && f.clarity >= MIN_CLARITY && f.rms >= minRms, f.frequencyHz, f.hopSize as HopSize);
    if (!pitch.active || pitch.inGrace || pitch.displayAbsCents === null) continue;
    // The reading describes the middle of the analysis window.
    points.push({ t: f.timestampMs - f.windowMs / 2, midi: hzToMidi(absCentsToHz(pitch.displayAbsCents)) });
  }
  return points;
}

/** Turn a pitch curve into notes, named on the song's own tuning (few are at exactly A4 = 440 Hz). */
export function groupNotes(points: readonly { t: number; midi: number }[]): Melody {
  const held: { start: number; end: number; pitch: number }[] = [];
  let start = 0;
  let last = 0;
  let sum = 0;
  let count = 0;
  const finish = () => {
    if (count > 0 && last - start >= MIN_NOTE_MS) held.push({ start, end: last, pitch: sum / count });
    count = 0;
  };
  for (const { t, midi } of points) {
    if (count > 0 && (t - last > MAX_GAP_MS || Math.abs(midi - sum / count) > NOTE_SPREAD_SEMITONES)) finish();
    if (count === 0) {
      start = t;
      sum = 0;
    }
    sum += midi;
    count++;
    last = t;
  }
  finish();
  const tuning = tuningOf(held);
  return { notes: held.map((n) => ({ startMs: Math.round(n.start), endMs: Math.round(n.end), midi: Math.round(n.pitch - tuning) })), tuning };
}

/** How clearly the notes must agree on a tuning (0–1) before it is trusted; an unaccompanied singer drifts. */
const MIN_TUNING_AGREEMENT = 0.3;

/** How far the song is tuned from A4 = 440 Hz, in semitones (−0.5 to 0.5). */
function tuningOf(held: readonly { start: number; end: number; pitch: number }[]): number {
  let x = 0;
  let y = 0;
  let total = 0;
  for (const n of held) {
    const ms = n.end - n.start;
    x += ms * Math.cos(2 * Math.PI * n.pitch);
    y += ms * Math.sin(2 * Math.PI * n.pitch);
    total += ms;
  }
  return Math.hypot(x, y) >= MIN_TUNING_AGREEMENT * total ? Math.atan2(y, x) / (2 * Math.PI) : 0;
}

/** Total singing time per note, in ms. */
export function timePerNote(notes: readonly SungNote[]): Map<number, number> {
  const time = new Map<number, number>();
  for (const n of notes) time.set(n.midi, (time.get(n.midi) ?? 0) + n.endMs - n.startMs);
  return time;
}

/** A song's lowest or highest note must be sung at least this long in total. */
const MIN_EXTREME_MS = 300;
/** A lone extreme this far from every other note is probably an octave error or an instrument… */
const LONE_GAP_SEMITONES = 7;
/** …unless it is sung for at least this long. */
const LONE_MIN_MS = 1500;

/** Lowest and highest note of the melody, leaving out stray readings. Null when nothing was sung. */
export function songRange(notes: readonly SungNote[]): NoteRange | null {
  const time = timePerNote(notes.filter((n) => !n.other));
  const solid = [...time.keys()].filter((m) => time.get(m)! >= MIN_EXTREME_MS);
  const kept = (solid.length ? solid : [...time.keys()]).sort((a, b) => a - b);
  if (kept.length === 0) return null;
  const lone = (edge: number, next: number) => Math.abs(edge - next) >= LONE_GAP_SEMITONES && time.get(edge)! < LONE_MIN_MS;
  while (kept.length > 1 && lone(kept[0], kept[1])) kept.shift();
  while (kept.length > 1 && lone(kept.at(-1)!, kept.at(-2)!)) kept.pop();
  return { low: kept[0], high: kept.at(-1)! };
}

/** The range without its lowest or highest note, when that was not the singer. */
export function dropEnd(notes: readonly SungNote[], range: NoteRange, end: 'low' | 'high'): NoteRange {
  const rest = songRange(notes.filter((n) => n.midi >= range.low && n.midi <= range.high && n.midi !== range[end]));
  return rest ? { ...range, [end]: rest[end] } : range;
}

/** Up to `max` places to hear a note, the longest ones, in song order (ms). */
export function placesOf(notes: readonly SungNote[], midi: number, max = 3): number[] {
  return notes
    .filter((n) => n.midi === midi)
    .sort((a, b) => Number(a.other ?? false) - Number(b.other ?? false) || b.endMs - b.startMs - (a.endMs - a.startMs))
    .slice(0, max)
    .map((n) => n.startMs)
    .sort((a, b) => a - b);
}

/** Notes beyond the range that were left out as someone else's, lowest first. */
export function leftOut(notes: readonly SungNote[], range: NoteRange): number[] {
  const time = timePerNote(notes.filter((n) => n.other && (n.midi < range.low || n.midi > range.high)));
  return [...time.keys()].filter((m) => time.get(m)! >= MIN_EXTREME_MS).sort((a, b) => a - b);
}
