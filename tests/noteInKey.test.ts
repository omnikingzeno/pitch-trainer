import { describe, expect, it } from 'vitest';
import { PIANO_HIGH_MIDI, PIANO_LOW_MIDI } from '../src/audio/audioPlayer';
import { SCALE_STEPS, anchorChords, asDegree, keyName, makeKeyQuestion, spelledScale } from '../src/audio/noteInKey';

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const pcs = (notes: readonly number[]) => [...new Set(notes.map((n) => n % 12))].sort((a, b) => a - b);

describe('key spelling', () => {
  it('uses conventional key-signature names', () => {
    expect(keyName(1, 'major')).toBe('D♭ major');
    expect(keyName(6, 'major')).toBe('F♯ major');
    expect(keyName(1, 'minor')).toBe('C♯ minor');
    expect(keyName(8, 'minor')).toBe('G♯ minor');
    expect(spelledScale(2, 'major')).toEqual(['D', 'E', 'F#', 'G', 'A', 'B', 'C#']);
    expect(spelledScale(9, 'minor')).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  });
});

describe('anchor chords', () => {
  it('C major cadence is I–IV–V–I with the right chord tones and bass', () => {
    const [I, IV, V, I2] = anchorChords(0, 'major', 'cadence');
    expect(I).toEqual([48, 60, 64, 67]);
    expect(pcs(IV)).toEqual([0, 5, 9]);
    expect(IV[0] % 12).toBe(5);
    expect(pcs(V)).toEqual([2, 7, 11]);
    expect(V[0] % 12).toBe(7);
    expect(pcs(I2)).toEqual([0, 4, 7]);
    expect(I2[0]).toBe(48);
  });

  it('minor keys use iv and the harmonic-minor V (raised 7th)', () => {
    const [i, iv, V] = anchorChords(9, 'minor', 'cadence'); // A minor
    expect(pcs(i)).toEqual([0, 4, 9]); // A C E
    expect(pcs(iv)).toEqual([2, 5, 9]); // D F A
    expect(pcs(V)).toEqual([4, 8, 11]); // E G# B
  });

  it('voice-leads the right hand smoothly and stays in C3–C6 for every key', () => {
    for (const mode of ['major', 'minor'] as const) {
      for (let tonic = 0; tonic < 12; tonic++) {
        const chords = anchorChords(tonic, mode, 'cadence');
        expect(chords).toHaveLength(4);
        for (const c of chords) {
          expect(c[0]).toBeGreaterThanOrEqual(PIANO_LOW_MIDI);
          expect(c[0]).toBeLessThan(PIANO_LOW_MIDI + 12);
          expect(Math.max(...c)).toBeLessThanOrEqual(PIANO_HIGH_MIDI);
          expect(c[0]).toBeLessThan(c[1]); // bass below the right hand
        }
        for (let k = 1; k < chords.length; k++) {
          // Every right-hand voice moves by at most a major third.
          const steps = chords[k].slice(1).map((n, i) => Math.abs(n - chords[k - 1][i + 1]));
          expect(Math.max(...steps), `${keyName(tonic, mode)} chord ${k}`).toBeLessThanOrEqual(4);
        }
      }
    }
  });

  it('tonic anchor is a single tonic chord; none is empty', () => {
    expect(anchorChords(7, 'major', 'tonic')).toEqual([[55, 67, 71, 74]]);
    expect(anchorChords(7, 'major', 'none')).toEqual([]);
  });
});

describe('note-in-key questions', () => {
  it('target is the asked scale degree of the key, inside the piano range', () => {
    const rnd = lcg(11);
    for (let i = 0; i < 2000; i++) {
      const mode = i % 2 ? 'major' : 'minor';
      const q = makeKeyQuestion({ tonic: 'random', mode, anchor: 'cadence', degrees: [1, 2, 3, 4, 5, 6, 7] }, rnd);
      expect(((q.target - q.tonic) % 12 + 12) % 12).toBe(SCALE_STEPS[mode][q.degree - 1]);
      expect(q.target).toBeGreaterThanOrEqual(PIANO_LOW_MIDI);
      expect(q.target).toBeLessThanOrEqual(PIANO_HIGH_MIDI);
    }
  });

  it('a fixed key stays fixed and only enabled degrees are asked', () => {
    const rnd = lcg(5);
    for (let i = 0; i < 300; i++) {
      const q = makeKeyQuestion({ tonic: 2, mode: 'major', anchor: 'tonic', degrees: [1, 3, 5] }, rnd);
      expect(q.tonic).toBe(2);
      expect([1, 3, 5]).toContain(q.degree);
    }
  });

  it('asDegree keeps the key and octave', () => {
    const q = makeKeyQuestion({ tonic: 0, mode: 'major', anchor: 'none', degrees: [1, 5] }, () => 0);
    expect(q).toMatchObject({ degree: 1, target: 48 });
    expect(asDegree(q, 5).target).toBe(55);
    expect(asDegree(q, 7).target).toBe(59);
  });
});
