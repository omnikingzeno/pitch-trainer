import { describe, expect, it } from 'vitest';
import { VoiceTrail, matchesSong, noteAt } from '../src/audio/singAlong';
import type { SungNote } from '../src/audio/songRange';

const notes: SungNote[] = [
  { startMs: 1000, endMs: 2000, midi: 60 },
  { startMs: 2000, endMs: 2400, midi: 84, other: true },
  { startMs: 2500, endMs: 3500, midi: 64 },
];

describe('the song’s note', () => {
  it('is found by time, leaving out other voices', () => {
    expect([500, 1000, 1999, 2200, 2450, 3000, 4000].map((ms) => noteAt(notes, ms)?.midi ?? null)).toEqual([null, 60, 60, null, null, 64, null]);
    expect(noteAt([], 0)).toBeNull();
  });

  it('is matched within half a semitone, with some freedom in time', () => {
    expect(matchesSong(notes, 1500, 60.4)).toBe(true);
    expect(matchesSong(notes, 1500, 60.7)).toBe(false);
    expect(matchesSong(notes, 900, 60)).toBe(true); // slightly early
    expect(matchesSong(notes, 2380, 64)).toBe(true); // the next note, slightly early
    expect(matchesSong(notes, 5000, 60)).toBeNull();
  });
});

describe('VoiceTrail', () => {
  it('moves someone singing an octave lower to the song’s octave, and keeps wrong notes wrong', () => {
    const trail = new VoiceTrail();
    for (let i = 0; i < 50; i++) expect(trail.place(48.2, 60)).toBeCloseTo(60.2);
    expect(trail.octave).toBe(12);
    expect(trail.place(51, 60)).toBe(63); // a wrong note
    expect(trail.place(52, null)).toBe(64); // between notes
  });

  it('is not confused by a few stray readings, but follows a lasting change of octave', () => {
    const trail = new VoiceTrail();
    for (let i = 0; i < 100; i++) trail.place(60, 60);
    for (let i = 0; i < 10; i++) expect(trail.place(48, 60)).toBe(48);
    for (let i = 0; i < 140; i++) trail.place(48, 60);
    expect(trail.octave).toBe(12);
  });

  it('replaces what was sung when a part is repeated', () => {
    const trail = new VoiceTrail();
    for (const ms of [0, 10, 20, 30]) trail.add(ms, 60);
    trail.add(15, 62);
    expect(trail.points).toEqual([{ ms: 0, midi: 60 }, { ms: 10, midi: 60 }, { ms: 15, midi: 62 }]);
  });
});
