import { describe, expect, it } from 'vitest';
import { PIANO_HIGH_MIDI, PIANO_LOW_MIDI, PIANO_SAMPLE_FILES, intoPianoRange } from '../src/audio/audioPlayer';
import { INTERVALS, ROOT_HIGH_MIDI, ROOT_LOW_MIDI, makeQuestion, playbackOrder, recordAnswer } from '../src/audio/intervals';
import { noteNameToMidi } from '../src/audio/pitchMath';

function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

describe('interval definitions', () => {
  it('covers m2 … P8 with tonal names', () => {
    expect(INTERVALS).toHaveLength(12);
    expect(INTERVALS.map((i) => i.short)).toEqual(['m2', 'M2', 'm3', 'M3', 'P4', 'TT', 'P5', 'm6', 'M6', 'm7', 'M7', 'P8']);
    expect(INTERVALS[6].tonal).toBe('5P');
    expect(INTERVALS[11].tonal).toBe('8P');
  });
});

describe('makeQuestion', () => {
  it('keeps every note inside the sampled C3–C6 range with roots C3–C5', () => {
    const rand = seeded(1);
    const all = INTERVALS.map((i) => i.semitones);
    for (let k = 0; k < 2000; k++) {
      const q = makeQuestion(all, 'mixed', rand);
      expect(q.low).toBeGreaterThanOrEqual(ROOT_LOW_MIDI);
      expect(q.low).toBeLessThanOrEqual(ROOT_HIGH_MIDI);
      expect(q.high - q.low).toBe(q.semitones);
      expect(q.high).toBeLessThanOrEqual(PIANO_HIGH_MIDI);
    }
    expect(ROOT_LOW_MIDI).toBe(noteNameToMidi('C3'));
    expect(ROOT_HIGH_MIDI).toBe(noteNameToMidi('C5'));
  });

  it('only asks enabled intervals, avoids immediate repeats and honours direction', () => {
    const rand = seeded(2);
    let prev = makeQuestion([3, 7], 'descending', rand);
    for (let k = 0; k < 200; k++) {
      const q = makeQuestion([3, 7], 'descending', rand, prev);
      expect([3, 7]).toContain(q.semitones);
      expect(q.semitones).not.toBe(prev.semitones);
      expect(q.direction).toBe('descending');
      prev = q;
    }
    expect(() => makeQuestion([], 'ascending')).toThrow();
  });

  it('orders playback by direction', () => {
    const q = { semitones: 7, low: 60, high: 67 };
    expect(playbackOrder({ ...q, direction: 'ascending' })).toEqual([[60], [67]]);
    expect(playbackOrder({ ...q, direction: 'descending' })).toEqual([[67], [60]]);
    expect(playbackOrder({ ...q, direction: 'harmonic' })).toEqual([[60, 67]]);
  });

  it('records per-interval accuracy immutably', () => {
    const a = recordAnswer({}, 7, true);
    const b = recordAnswer(a, 7, false);
    expect(a[7]).toEqual({ attempts: 1, correct: 1 });
    expect(b[7]).toEqual({ attempts: 2, correct: 1 });
  });
});

describe('piano sample map', () => {
  it('has 13 minor-third samples from C3 to C6', () => {
    expect(PIANO_SAMPLE_FILES).toHaveLength(13);
    expect(PIANO_LOW_MIDI).toBe(48);
    expect(PIANO_HIGH_MIDI).toBe(84);
  });

  it('shifts out-of-range targets by whole octaves into C3–C6', () => {
    expect(intoPianoRange(noteNameToMidi('E1'))).toBe(noteNameToMidi('E3'));
    expect(intoPianoRange(noteNameToMidi('C7'))).toBe(noteNameToMidi('C6'));
    expect(intoPianoRange(noteNameToMidi('A4'))).toBe(noteNameToMidi('A4'));
  });
});
