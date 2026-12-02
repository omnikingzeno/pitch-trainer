import { describe, expect, it } from 'vitest';
import {
  ProgressStore,
  STORAGE_KEY,
  defaultProgress,
  holdKey,
  parseProgress,
  totals,
  withAnswer,
  withBestHold,
  withSettings,
  type StorageLike,
} from '../src/state/progressStore';

class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  failWrites = false;
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.failWrites) throw new DOMException('quota', 'QuotaExceededError');
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

describe('progress document parsing', () => {
  it('missing, corrupt or wrong-version documents fall back to defaults', () => {
    expect(parseProgress(null)).toEqual(defaultProgress());
    expect(parseProgress('{not json')).toEqual(defaultProgress());
    expect(parseProgress('[]')).toEqual(defaultProgress());
    expect(parseProgress(JSON.stringify({ version: 99, intervals: { 4: { attempts: 1, correct: 1 } } }))).toEqual(defaultProgress());
  });

  it('keeps valid fields and drops invalid ones individually', () => {
    const p = parseProgress(
      JSON.stringify({
        version: 1,
        intervals: { '4': { attempts: 5, correct: 3 }, '5': { attempts: 2, correct: 9 }, '7': 'x', 'bad key!': { attempts: 1, correct: 1 } },
        bestHoldMs: { standard: 4200, pro: -5, beginner: 'long' },
        settings: {
          intervals: { enabled: [7, 7, 3, 99], direction: 'sideways' },
          noteInKey: { tonic: 'random', mode: 'minor', degrees: [1] },
          hold: { tolerance: 'pro', strict: 'yes' },
        },
      }),
    );
    expect(p.intervals).toEqual({ '4': { attempts: 5, correct: 3 } });
    expect(p.bestHoldMs).toEqual({ standard: 4200 });
    expect(p.settings.intervals).toEqual({ enabled: [3, 7], direction: 'ascending' });
    expect(p.settings.noteInKey).toMatchObject({ tonic: 'random', mode: 'minor', degrees: [1, 3, 5], anchor: 'cadence' });
    expect(p.settings.hold).toMatchObject({ tolerance: 'pro', strict: false });
  });
});

describe('pure updates', () => {
  it('records answers per key with a timestamp', () => {
    let p = defaultProgress();
    p = withAnswer(p, 'chords', 'maj', true, new Date('2026-11-28T10:00:00Z'));
    p = withAnswer(p, 'chords', 'maj', false);
    p = withAnswer(p, 'notesInKey', 'major:3', true);
    expect(p.chords.maj).toMatchObject({ attempts: 2, correct: 1 });
    expect(totals(p.notesInKey)).toEqual({ attempts: 1, correct: 1 });
  });

  it('only raises a best hold, per tolerance and strict mode', () => {
    let p = defaultProgress();
    p = withBestHold(p, holdKey('standard', false), 3000);
    const same = withBestHold(p, holdKey('standard', false), 2000);
    expect(same).toBe(p);
    p = withBestHold(p, holdKey('standard', true), 1500);
    expect(p.bestHoldMs).toEqual({ standard: 3000, 'standard-strict': 1500 });
  });

  it('patches one settings section', () => {
    const p = withSettings(defaultProgress(), 'chords', { inversions: true });
    expect(p.settings.chords).toEqual({ ...defaultProgress().settings.chords, inversions: true });
    expect(p.settings.intervals).toEqual(defaultProgress().settings.intervals);
  });
});

describe('ProgressStore', () => {
  it('persists updates and reloads them in a new store', () => {
    const storage = new MemoryStorage();
    const a = new ProgressStore(storage);
    let notified = 0;
    a.subscribe(() => notified++);
    a.update((p) => withAnswer(p, 'intervals', '7', true));
    expect(notified).toBe(1);
    expect(new ProgressStore(storage).getSnapshot().intervals['7']).toMatchObject({ attempts: 1, correct: 1 });
  });

  it('keeps a valid Mic check record, drops an invalid one, and keeps it on reset', () => {
    const rec = { at: '2026-12-02T10:00:00.000Z', noiseDbfs: -62.5, snrDb: 41, peakDbfs: -9, echoSec: 0.5, bandwidth: 'wideband' };
    expect(parseProgress(JSON.stringify({ version: 1, calibration: rec })).calibration).toEqual(rec);
    expect(parseProgress(JSON.stringify({ version: 1, calibration: { ...rec, noiseDbfs: 'loud' } })).calibration).toBeNull();
    expect(parseProgress(JSON.stringify({ version: 1, calibration: { ...rec, echoSec: -1, bandwidth: 'x' } })).calibration).toMatchObject({
      echoSec: null,
      bandwidth: 'unknown',
    });
    const s = new ProgressStore(new MemoryStorage());
    s.update((p) => ({ ...withAnswer(p, 'chords', 'maj', true), calibration: rec as never }));
    s.reset();
    expect(s.getSnapshot().calibration).toEqual(rec);
  });

  it('reset clears progress but keeps settings', () => {
    const storage = new MemoryStorage();
    const s = new ProgressStore(storage);
    s.update((p) => withSettings(withAnswer(p, 'intervals', '7', true), 'chords', { playback: 'arpeggio' }));
    s.reset();
    expect(s.getSnapshot().intervals).toEqual({});
    expect(s.getSnapshot().settings.chords.playback).toBe('arpeggio');
    expect(parseProgress(storage.getItem(STORAGE_KEY)).settings.chords.playback).toBe('arpeggio');
  });

  it('keeps working in memory when storage writes fail or storage is missing', () => {
    const storage = new MemoryStorage();
    storage.failWrites = true;
    const s = new ProgressStore(storage);
    s.update((p) => withAnswer(p, 'intervals', '4', true));
    expect(s.persistent).toBe(false);
    expect(s.getSnapshot().intervals['4'].attempts).toBe(1);
    const none = new ProgressStore(null);
    none.update((p) => withBestHold(p, 'pro', 900));
    expect(none.getSnapshot().bestHoldMs.pro).toBe(900);
    expect(none.persistent).toBe(false);
  });

  it('adopts a document written by another tab', () => {
    const s = new ProgressStore(new MemoryStorage());
    s.reload(JSON.stringify(withAnswer(defaultProgress(), 'chords', 'dim', false)));
    expect(s.getSnapshot().chords.dim).toMatchObject({ attempts: 1, correct: 0 });
  });
});
