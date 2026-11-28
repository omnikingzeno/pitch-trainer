import { describe, expect, it } from 'vitest';
import {
  absCentsToHz,
  foldCents,
  graceMs,
  hzToAbsCents,
  midiToHz,
  midiToNoteName,
  nearestNote,
  noteNameToMidi,
  octaveConfirmMs,
  windowMs,
} from '../src/audio/pitchMath';

describe('cents math', () => {
  it('maps A4 to 0 cents and octaves to ±1200', () => {
    expect(hzToAbsCents(440)).toBe(0);
    expect(hzToAbsCents(880)).toBeCloseTo(1200, 10);
    expect(hzToAbsCents(220)).toBeCloseTo(-1200, 10);
  });

  it('round-trips Hz ↔ absCents', () => {
    for (const hz of [65.406, 82.407, 261.626, 1046.5]) expect(absCentsToHz(hzToAbsCents(hz))).toBeCloseTo(hz, 9);
  });

  it('honours a custom concert pitch', () => {
    expect(hzToAbsCents(445, 445)).toBe(0);
    expect(midiToHz(69, 445)).toBe(445);
  });

  it('converts note names', () => {
    expect(noteNameToMidi('A4')).toBe(69);
    expect(noteNameToMidi('C4')).toBe(60);
    expect(noteNameToMidi('C2')).toBe(36);
    expect(noteNameToMidi('Bb3')).toBe(58);
    expect(noteNameToMidi('F#5')).toBe(78);
    expect(midiToNoteName(61)).toBe('C#4');
    expect(midiToNoteName(36)).toBe('C2');
    expect(midiToHz(noteNameToMidi('C2'))).toBeCloseTo(65.406, 3);
  });

  it('finds the nearest note and signed cent offset', () => {
    const n = nearestNote(440 * 2 ** (10 / 1200));
    expect(n.name).toBe('A4');
    expect(n.cents).toBeCloseTo(10, 9);
    expect(nearestNote(440 * 2 ** (-60 / 1200)).name).toBe('G#4');
  });
});

describe('octave folding (applied last)', () => {
  it('folds into [-600, 600)', () => {
    expect(foldCents(0)).toBe(0);
    expect(foldCents(1200)).toBe(0);
    expect(foldCents(-1200)).toBe(0);
    expect(foldCents(1210)).toBeCloseTo(10, 9);
    expect(foldCents(-1190)).toBeCloseTo(10, 9);
    expect(foldCents(2405)).toBeCloseTo(5, 9);
    expect(foldCents(599)).toBe(599);
    expect(foldCents(600)).toBe(-600);
    expect(foldCents(-601)).toBe(599);
  });
});

describe('window-derived guard timing', () => {
  it('derives octaveConfirmMs ≈ 161 ms @ 48 kHz and ≈ 168 ms @ 44.1 kHz', () => {
    expect(windowMs(4096, 48000)).toBeCloseTo(85.333, 3);
    expect(octaveConfirmMs(4096, 48000)).toBe(161);
    expect(octaveConfirmMs(4096, 44100)).toBe(168);
  });

  for (const sr of [44100, 48000]) {
    it(`enforces octaveConfirmMs < graceMs @ ${sr} Hz`, () => {
      expect(octaveConfirmMs(4096, sr)).toBeLessThan(graceMs(4096, sr));
      expect(graceMs(4096, sr)).toBeGreaterThanOrEqual(200);
    });
  }

  it('keeps the invariant for any plausible sample rate', () => {
    for (const sr of [8000, 16000, 22050, 32000, 44100, 48000, 96000]) {
      expect(octaveConfirmMs(4096, sr)).toBeLessThan(graceMs(4096, sr));
    }
  });
});
