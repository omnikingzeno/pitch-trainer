/**
 * Local progress & settings persistence.
 *
 * One versioned JSON document in localStorage. Everything read back is
 * validated field by field and merged over defaults, so a corrupt, partial or
 * older document never breaks the app. When storage is unavailable (private
 * mode, quota, disabled) the store keeps working in memory for the session.
 *
 * Documents saved before `settings.general` or `settings.tuner` existed simply
 * get the defaults for them.
 */
import { useSyncExternalStore } from 'react';
import type { Splitter } from '../separation/protocol';

export const STORAGE_KEY = 'pitch-trainer:progress';
export const SCHEMA_VERSION = 1;

export interface Tally {
  attempts: number;
  correct: number;
  /** ISO timestamp of the latest attempt. */
  last?: string;
}

export type ToleranceSetting = 'beginner' | 'standard' | 'pro';
export type IntervalDirectionSetting = 'ascending' | 'descending' | 'harmonic' | 'mixed';
export type KeyModeSetting = 'major' | 'minor';
export type AnchorSetting = 'cadence' | 'tonic' | 'none';
export type ChordPlaybackSetting = 'block' | 'arpeggio';

export type NotationSetting = 'western' | 'solfege' | 'sargam';
export const A4_MIN_HZ = 430;
export const A4_MAX_HZ = 450;
export const VOICE_DELAY_MIN_MS = -200;
export const VOICE_DELAY_MAX_MS = 500;

export interface Settings {
  general: {
    notation: NotationSetting;
    /** Pitch class of Sa for sargam (0 = C). */
    saPc: number;
    /** Concert pitch: A4 in Hz, 430–450. */
    a4Hz: number;
    /** Which model separates songs; `auto` picks one for the device. */
    splitter: 'auto' | Splitter;
    /** Singing along: how much too late the singer's voice arrives, beyond what the app can tell. */
    voiceDelayMs: number;
  };
  intervals: { enabled: number[]; direction: IntervalDirectionSetting };
  noteInKey: {
    /** Tonic pitch class 0–11, or 'random' for a new key every question. */
    tonic: number | 'random';
    mode: KeyModeSetting;
    anchor: AnchorSetting;
    /** Scale degrees 1–7 to ask. */
    degrees: number[];
  };
  chords: { qualities: string[]; inversions: boolean; playback: ChordPlaybackSetting };
  /** voiceType: a VOICE_TYPES id, or 'mine' for the singer's own measured range. */
  hold: { voiceType: string; tolerance: ToleranceSetting; octaveAgnostic: boolean; strict: boolean };
  /** Instrument preset id (INSTRUMENTS in audio/tuner.ts); unknown ids fall back to chromatic. */
  tuner: { instrument: string };
}

/** Last Mic check result (environment, not progress: kept on reset). */
export interface CalibrationRecord {
  at: string;
  noiseDbfs: number;
  snrDb: number | null;
  peakDbfs: number | null;
  /** Estimated RT60 (s); lengthens the playback-lock cooldown. */
  echoSec: number | null;
  bandwidth: 'wideband' | 'narrowband' | 'unknown';
}

/** One finished vocal range test. */
export interface VocalRangeRecord {
  at: string;
  /** Lowest and highest held notes (MIDI). */
  low: number;
  high: number;
  /** Where the singer says their voice changes to falsetto or head voice. */
  breakMidi: number | null;
}

/** Oldest results are dropped beyond this many. */
export const MAX_VOCAL_RANGES = 50;

export interface Progress {
  version: typeof SCHEMA_VERSION;
  /** Keyed by semitones ("1"–"12"). */
  intervals: Record<string, Tally>;
  /** Keyed by "major:3", "minor:6", … */
  notesInKey: Record<string, Tally>;
  /** Keyed by chord quality id ("maj", "min7", …). */
  chords: Record<string, Tally>;
  /** Best hold in ms, keyed by tolerance tier, with "-strict" for strict mode. */
  bestHoldMs: Record<string, number>;
  /** Vocal range results, oldest first. */
  vocalRanges: VocalRangeRecord[];
  calibration: CalibrationRecord | null;
  settings: Settings;
}

export function defaultSettings(): Settings {
  return {
    general: { notation: 'western', saPc: 0, a4Hz: 440, splitter: 'auto', voiceDelayMs: 0 },
    intervals: { enabled: [4, 5, 7, 12], direction: 'ascending' },
    noteInKey: { tonic: 0, mode: 'major', anchor: 'cadence', degrees: [1, 3, 5] },
    chords: { qualities: ['maj', 'min'], inversions: false, playback: 'block' },
    hold: { voiceType: 'baritone', tolerance: 'standard', octaveAgnostic: true, strict: false },
    tuner: { instrument: 'chromatic' },
  };
}

export function defaultProgress(): Progress {
  return { version: SCHEMA_VERSION, intervals: {}, notesInKey: {}, chords: {}, bestHoldMs: {}, vocalRanges: [], calibration: null, settings: defaultSettings() };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e9;
const KEY_RE = /^[\w:-]{1,32}$/;

function tallies(v: unknown): Record<string, Tally> {
  const out: Record<string, Tally> = {};
  if (!isObj(v)) return out;
  for (const [k, t] of Object.entries(v)) {
    if (!KEY_RE.test(k) || !isObj(t) || !isCount(t.attempts) || !isCount(t.correct) || t.correct > t.attempts) continue;
    out[k] = { attempts: t.attempts, correct: t.correct, ...(typeof t.last === 'string' && t.last.length <= 40 ? { last: t.last } : {}) };
  }
  return out;
}

function bests(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isObj(v)) return out;
  for (const [k, ms] of Object.entries(v)) {
    if (KEY_RE.test(k) && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms < 864e5) out[k] = ms;
  }
  return out;
}

const isMidi = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 127;

function vocalRanges(v: unknown): VocalRangeRecord[] {
  if (!Array.isArray(v)) return [];
  return v
    .flatMap((r): VocalRangeRecord[] => {
      if (!isObj(r) || typeof r.at !== 'string' || r.at.length > 40 || !isMidi(r.low) || !isMidi(r.high) || r.low >= r.high) return [];
      const inRange = isMidi(r.breakMidi) && r.breakMidi >= r.low && r.breakMidi <= r.high;
      return [{ at: r.at, low: r.low, high: r.high, breakMidi: inRange ? (r.breakMidi as number) : null }];
    })
    .slice(-MAX_VOCAL_RANGES);
}

const finiteIn = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

function calibration(v: unknown): CalibrationRecord | null {
  if (!isObj(v) || typeof v.at !== 'string' || v.at.length > 40 || !finiteIn(v.noiseDbfs, -200, 0)) return null;
  const opt = (x: unknown, lo: number, hi: number) => (finiteIn(x, lo, hi) ? x : null);
  return {
    at: v.at,
    noiseDbfs: v.noiseDbfs,
    snrDb: opt(v.snrDb, -200, 200),
    peakDbfs: opt(v.peakDbfs, -200, 0),
    echoSec: opt(v.echoSec, 0, 10),
    bandwidth: oneOf(v.bandwidth, ['wideband', 'narrowband', 'unknown'], 'unknown'),
  };
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

function intList(v: unknown, min: number, max: number, fallback: number[], minLength = 1): number[] {
  if (!Array.isArray(v)) return fallback;
  const out = [...new Set(v.filter((x): x is number => Number.isInteger(x) && x >= min && x <= max))].sort((a, b) => a - b);
  return out.length >= minLength ? out : fallback;
}

function settings(v: unknown): Settings {
  const d = defaultSettings();
  if (!isObj(v)) return d;
  const ge = isObj(v.general) ? v.general : {};
  const iv = isObj(v.intervals) ? v.intervals : {};
  const nk = isObj(v.noteInKey) ? v.noteInKey : {};
  const ch = isObj(v.chords) ? v.chords : {};
  const ho = isObj(v.hold) ? v.hold : {};
  const tu = isObj(v.tuner) ? v.tuner : {};
  return {
    general: {
      notation: oneOf(ge.notation, ['western', 'solfege', 'sargam'], d.general.notation),
      saPc: Number.isInteger(ge.saPc) && (ge.saPc as number) >= 0 && (ge.saPc as number) < 12 ? (ge.saPc as number) : d.general.saPc,
      a4Hz: Number.isInteger(ge.a4Hz) && (ge.a4Hz as number) >= A4_MIN_HZ && (ge.a4Hz as number) <= A4_MAX_HZ ? (ge.a4Hz as number) : d.general.a4Hz,
      splitter: oneOf(ge.splitter, ['auto', 'quick', 'best'], d.general.splitter),
      voiceDelayMs:
        Number.isInteger(ge.voiceDelayMs) && (ge.voiceDelayMs as number) >= VOICE_DELAY_MIN_MS && (ge.voiceDelayMs as number) <= VOICE_DELAY_MAX_MS
          ? (ge.voiceDelayMs as number)
          : d.general.voiceDelayMs,
    },
    intervals: {
      enabled: intList(iv.enabled, 1, 12, d.intervals.enabled, 2),
      direction: oneOf(iv.direction, ['ascending', 'descending', 'harmonic', 'mixed'], d.intervals.direction),
    },
    noteInKey: {
      tonic: nk.tonic === 'random' ? 'random' : Number.isInteger(nk.tonic) && (nk.tonic as number) >= 0 && (nk.tonic as number) < 12 ? (nk.tonic as number) : d.noteInKey.tonic,
      mode: oneOf(nk.mode, ['major', 'minor'], d.noteInKey.mode),
      anchor: oneOf(nk.anchor, ['cadence', 'tonic', 'none'], d.noteInKey.anchor),
      degrees: intList(nk.degrees, 1, 7, d.noteInKey.degrees, 2),
    },
    chords: {
      qualities:
        Array.isArray(ch.qualities) && ch.qualities.filter((q) => typeof q === 'string' && KEY_RE.test(q)).length >= 2
          ? [...new Set(ch.qualities.filter((q): q is string => typeof q === 'string' && KEY_RE.test(q)))]
          : d.chords.qualities,
      inversions: typeof ch.inversions === 'boolean' ? ch.inversions : d.chords.inversions,
      playback: oneOf(ch.playback, ['block', 'arpeggio'], d.chords.playback),
    },
    hold: {
      voiceType: typeof ho.voiceType === 'string' && KEY_RE.test(ho.voiceType) ? ho.voiceType : d.hold.voiceType,
      tolerance: oneOf(ho.tolerance, ['beginner', 'standard', 'pro'], d.hold.tolerance),
      octaveAgnostic: typeof ho.octaveAgnostic === 'boolean' ? ho.octaveAgnostic : d.hold.octaveAgnostic,
      strict: typeof ho.strict === 'boolean' ? ho.strict : d.hold.strict,
    },
    tuner: {
      instrument: typeof tu.instrument === 'string' && KEY_RE.test(tu.instrument) ? tu.instrument : d.tuner.instrument,
    },
  };
}

/** Parse a stored document, keeping every valid field and defaulting the rest. */
export function parseProgress(raw: string | null): Progress {
  if (!raw) return defaultProgress();
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return defaultProgress();
  }
  if (!isObj(v) || v.version !== SCHEMA_VERSION) return defaultProgress();
  return {
    version: SCHEMA_VERSION,
    intervals: tallies(v.intervals),
    notesInKey: tallies(v.notesInKey),
    chords: tallies(v.chords),
    bestHoldMs: bests(v.bestHoldMs),
    vocalRanges: vocalRanges(v.vocalRanges),
    calibration: calibration(v.calibration),
    settings: settings(v.settings),
  };
}

// ---------------------------------------------------------------------------
// Pure updates
// ---------------------------------------------------------------------------

export type TallyTrack = 'intervals' | 'notesInKey' | 'chords';

export function withAnswer(p: Progress, track: TallyTrack, key: string, correct: boolean, now = new Date()): Progress {
  const prev = p[track][key] ?? { attempts: 0, correct: 0 };
  return {
    ...p,
    [track]: { ...p[track], [key]: { attempts: prev.attempts + 1, correct: prev.correct + (correct ? 1 : 0), last: now.toISOString() } },
  };
}

export function holdKey(tolerance: ToleranceSetting, strict: boolean): string {
  return strict ? `${tolerance}-strict` : tolerance;
}

export function withBestHold(p: Progress, key: string, ms: number): Progress {
  if (!(ms > (p.bestHoldMs[key] ?? 0))) return p;
  return { ...p, bestHoldMs: { ...p.bestHoldMs, [key]: ms } };
}

export function withVocalRange(p: Progress, record: VocalRangeRecord): Progress {
  return { ...p, vocalRanges: [...p.vocalRanges, record].slice(-MAX_VOCAL_RANGES) };
}

/** Change (or, with null, delete) the result saved at `at`. */
export function withVocalRangeEdit(p: Progress, at: string, patch: Partial<VocalRangeRecord> | null): Progress {
  return { ...p, vocalRanges: p.vocalRanges.flatMap((r) => (r.at !== at ? [r] : patch ? [{ ...r, ...patch }] : [])) };
}

export function latestVocalRange(p: Progress): VocalRangeRecord | null {
  return p.vocalRanges.at(-1) ?? null;
}

export function withSettings<K extends keyof Settings>(p: Progress, section: K, patch: Partial<Settings[K]>): Progress {
  return { ...p, settings: { ...p.settings, [section]: { ...p.settings[section], ...patch } } };
}

export function totals(t: Record<string, Tally>): Tally {
  let attempts = 0;
  let correct = 0;
  for (const v of Object.values(t)) {
    attempts += v.attempts;
    correct += v.correct;
  }
  return { attempts, correct };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class ProgressStore {
  private state: Progress;
  private readonly listeners = new Set<() => void>();
  private readonly storage: StorageLike | null;
  /** False after a failed write (quota, private mode): progress is session-only. */
  persistent: boolean;

  constructor(storage: StorageLike | null) {
    this.storage = storage;
    let raw: string | null = null;
    try {
      raw = storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      this.storage = null;
    }
    this.persistent = this.storage !== null;
    this.state = parseProgress(raw);
  }

  readonly getSnapshot = (): Progress => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(fn: (p: Progress) => Progress): void {
    const next = fn(this.state);
    if (next === this.state) return;
    this.state = next;
    this.write();
    this.emit();
  }

  reset(): void {
    this.state = { ...defaultProgress(), settings: this.state.settings, calibration: this.state.calibration };
    this.write();
    this.emit();
  }

  /** Adopt a document written by another tab. */
  reload(raw: string | null): void {
    this.state = parseProgress(raw);
    this.emit();
  }

  private write(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      this.persistent = true;
    } catch {
      this.persistent = false;
    }
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export const progressStore = new ProgressStore(browserStorage());

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) progressStore.reload(e.newValue);
  });
}

export function useProgress(): Progress {
  return useSyncExternalStore(progressStore.subscribe, progressStore.getSnapshot, progressStore.getSnapshot);
}
