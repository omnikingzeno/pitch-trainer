import { describe, expect, it } from 'vitest';
import { PIANO_HIGH_MIDI, PIANO_LOW_MIDI } from '../src/audio/audioPlayer';
import { CHORD_BY_ID, CHORD_QUALITIES, asQuality, makeChordQuestion, voiceChord } from '../src/audio/chords';

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe('chord voicing', () => {
  it('builds root-position triads and sevenths from their intervals', () => {
    expect(voiceChord(60, CHORD_BY_ID.get('maj')!.intervals)).toEqual([60, 64, 67]);
    expect(voiceChord(57, CHORD_BY_ID.get('min7')!.intervals)).toEqual([57, 60, 64, 67]);
    expect(voiceChord(59, CHORD_BY_ID.get('hdim7')!.intervals)).toEqual([59, 62, 65, 69]);
  });

  it('inverts by moving the lowest tones up an octave', () => {
    const maj = CHORD_BY_ID.get('maj')!.intervals;
    expect(voiceChord(60, maj, 1)).toEqual([64, 67, 72]);
    expect(voiceChord(60, maj, 2)).toEqual([67, 72, 76]);
    expect(voiceChord(55, CHORD_BY_ID.get('dom7')!.intervals, 3)).toEqual([65, 67, 71, 74]);
  });

  it('every quality and inversion keeps the root-relative pitch classes', () => {
    for (const c of CHORD_QUALITIES) {
      for (let inv = 0; inv < c.intervals.length; inv++) {
        const pcs = voiceChord(62, c.intervals, inv).map((n) => (n - 62 + 120) % 12).sort((a, b) => a - b);
        expect(pcs, `${c.id} inv ${inv}`).toEqual([...c.intervals].sort((a, b) => a - b));
      }
    }
  });
});

describe('chord questions', () => {
  it('stay inside the sampled C3–C6 range, with the lowest note at or below C5', () => {
    const rnd = lcg(42);
    const all = CHORD_QUALITIES.map((c) => c.id);
    for (let i = 0; i < 2000; i++) {
      const q = makeChordQuestion(all, true, rnd);
      expect(q.notes[0]).toBeGreaterThanOrEqual(PIANO_LOW_MIDI);
      expect(q.notes.at(-1)!).toBeLessThanOrEqual(PIANO_HIGH_MIDI);
      expect(q.notes[0]).toBeLessThanOrEqual(PIANO_LOW_MIDI + 24);
      expect(q.inversion).toBeLessThan(CHORD_BY_ID.get(q.quality)!.intervals.length);
    }
  });

  it('uses root position only unless inversions are enabled', () => {
    const rnd = lcg(7);
    for (let i = 0; i < 200; i++) expect(makeChordQuestion(['maj', 'dim7'], false, rnd).inversion).toBe(0);
  });

  it('avoids immediate repeats and covers every enabled quality', () => {
    const rnd = lcg(3);
    const seen = new Set<string>();
    let prev = makeChordQuestion(['maj', 'min', 'aug'], false, rnd);
    for (let i = 0; i < 300; i++) {
      const q = makeChordQuestion(['maj', 'min', 'aug'], false, rnd, prev);
      expect(q.quality).not.toBe(prev.quality);
      seen.add(q.quality);
      prev = q;
    }
    expect(seen).toEqual(new Set(['maj', 'min', 'aug']));
  });

  it('re-voices the same chord as another quality for comparison', () => {
    const q = { quality: 'maj', root: 60, inversion: 1, notes: [64, 67, 72] };
    expect(asQuality(q, 'min').notes).toEqual([63, 67, 72]);
    expect(asQuality(q, 'dom7').notes).toEqual([64, 67, 70, 72]);
  });
});
