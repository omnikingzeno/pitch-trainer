import { describe, expect, it } from 'vitest';
import { formatTime } from '../src/audio/formatTime';
import { midiToHz, noteNameToMidi } from '../src/audio/pitchMath';
import { fitSong, suggestKey, verdictOf } from '../src/audio/songFit';
import { dropEnd, findMelody, groupNotes, leftOut, markOthers, placesOf, songRange, type SungNote } from '../src/audio/songRange';
import { interleave } from '../src/audio/stereoWav';
import { synthVoice } from './helpers/voice';

const m = noteNameToMidi;
const range = (low: string, high: string) => ({ low: m(low), high: m(high) });
/** Every semitone of a range, one second each. */
const scale = (low: string, high: string): SungNote[] =>
  Array.from({ length: m(high) - m(low) + 1 }, (_, i) => ({ startMs: i * 1000, endMs: i * 1000 + 1000, midi: m(low) + i }));
const note = (name: string, startMs: number, ms: number): SungNote => ({ midi: m(name), startMs, endMs: startMs + ms });

describe('findMelody', () => {
  it('follows a melody, including repeated and short notes', () => {
    const SR = 44100;
    const seq = ['A3', 'C4', 'C4', 'E4', 'D4', 'G3'];
    const parts = seq.map((n) => synthVoice({ sampleRate: SR, seconds: 0.6, baseHz: midiToHz(m(n)), leadMs: 150, vibratoCents: 40, vibratoHz: 5.5 }));
    const voice = new Float32Array(parts.length * parts[0].length);
    parts.forEach((p, i) => voice.set(p, i * parts[0].length));
    const fractions: number[] = [];
    const { notes } = findMelody(interleave(voice, voice), SR, (f) => fractions.push(f));
    expect(notes.map((n) => n.midi)).toEqual(seq.map(m));
    notes.forEach((n, i) => {
      const onset = (i * parts[0].length * 1000) / SR + 150;
      expect(Math.abs(n.startMs - onset)).toBeLessThan(120);
    });
    expect(songRange(notes)).toEqual(range('G3', 'E4'));
    expect(fractions.every((f, i) => f <= 1 && (i === 0 || f > fractions[i - 1]))).toBe(true);
  });

  it('finds nothing in silence', () => {
    expect(findMelody(new Int16Array(88200), 44100).notes).toEqual([]);
    expect(songRange([])).toBeNull();
  });
});

describe('groupNotes', () => {
  const hold = (midi: number, from: number, ms: number) => Array.from({ length: ms / 10 }, (_, i) => ({ t: from + i * 10, midi }));

  it('names notes on the recording’s own tuning', () => {
    // 45 cents sharp with a little drift: plain rounding would split this between two notes.
    const points = [...hold(60.45, 0, 400), ...hold(62.52, 400, 400), ...hold(64.4, 800, 400)];
    const { notes, tuning } = groupNotes(points);
    expect(notes.map((n) => n.midi)).toEqual([60, 62, 64]);
    expect(tuning).toBeCloseTo(0.457, 2);
  });

  it('drops blips and bridges tiny gaps', () => {
    expect(groupNotes([...hold(60, 0, 400), ...hold(72, 400, 80), ...hold(60, 480, 400)]).notes.map((n) => n.midi)).toEqual([60, 60]);
    expect(groupNotes([...hold(60, 0, 300), ...hold(60, 340, 300)]).notes).toHaveLength(1);
  });
});

describe('backing singers and leaked instruments', () => {
  const lead = { db: -20, widthDb: -40 };
  /** 13 s of lead singing, A3–A4. */
  const song = scale('A3', 'A4');
  const mark = (extra: SungNote[], sound: typeof lead, songSound = lead) => markOthers([...song, ...extra], [...song.map(() => songSound), ...extra.map(() => sound)]);

  it('leaves out higher notes that are much quieter, and lower ones that are spread wide', () => {
    const flute = mark([note('E5', 14000, 800), note('G5', 15000, 800)], { db: -29, widthDb: -40 });
    expect(songRange(flute)).toEqual(range('A3', 'A4'));
    expect(leftOut(flute, range('A3', 'A4'))).toEqual([m('E5'), m('G5')]);
    expect(songRange(mark([note('D3', 14000, 800)], { db: -20, widthDb: -3 }))).toEqual(range('A3', 'A4'));
  });

  it('keeps notes that sound like the singer', () => {
    expect(songRange(mark([note('D5', 14000, 800)], { db: -23, widthDb: -36 }))).toEqual(range('A3', 'D5'));
    // Slightly beyond the range, a soft note is still trusted.
    expect(songRange(mark([note('G3', 14000, 800)], { db: -32, widthDb: -40 }))).toEqual(range('G3', 'A4'));
  });

  it('keeps the low notes of a soft verse', () => {
    const verse = ['A3', 'C4', 'E3', 'A3', 'B3', 'E3'].map((n, i) => note(n, 60_000 + i * 1000, 900));
    expect(songRange(mark(verse, { db: -30, widthDb: -40 }))).toEqual(range('E3', 'A4'));
  });

  it('finds quiet flute notes in real audio', () => {
    const SR = 44100;
    const tones = ['A3', 'C4', 'E4', 'C4', 'A3', 'A4', 'C5'];
    const parts = tones.map((n, i) => synthVoice({ sampleRate: SR, seconds: 0.8, baseHz: midiToHz(m(n)), leadMs: 100 }).map((x) => (i > 4 ? x * 0.3 : x)));
    const voice = new Float32Array(parts.length * parts[0].length);
    parts.forEach((p, i) => voice.set(p, i * parts[0].length));
    const { notes } = findMelody(interleave(voice, voice), SR);
    expect(songRange(notes)).toEqual(range('A3', 'E4'));
    expect(leftOut(notes, range('A3', 'E4'))).toEqual([m('A4'), m('C5')]);
  });

  it('removes a wrong end and says where a note can be heard', () => {
    const notes = [...song, note('E5', 14000, 800), note('E5', 20000, 2000), note('E5', 30000, 400), note('E5', 40000, 900)];
    expect(songRange(notes)).toEqual(range('A3', 'E5'));
    expect(dropEnd(notes, range('A3', 'E5'), 'high')).toEqual(range('A3', 'A4'));
    expect(dropEnd(notes, range('A3', 'E5'), 'low')).toEqual(range('A#3', 'E5'));
    expect(dropEnd([note('A3', 0, 900)], range('A3', 'A3'), 'low')).toEqual(range('A3', 'A3'));
    expect(placesOf(notes, m('E5'))).toEqual([14000, 20000, 40000]);
  });
});

describe('songRange', () => {
  it('ignores a brief extreme and a lone octave error, but keeps a real big leap', () => {
    const song = scale('A3', 'A4');
    expect(songRange([...song, note('C5', 20000, 160)])).toEqual(range('A3', 'A4'));
    expect(songRange([...song, note('A5', 20000, 500)])).toEqual(range('A3', 'A4'));
    expect(songRange([...song, note('A5', 20000, 2000)])).toEqual(range('A3', 'A5'));
    expect(songRange([note('A3', 0, 200)])).toEqual(range('A3', 'A3'));
  });
});

describe('song fit', () => {
  const singer = range('A2', 'E4');

  it('moves a song that is too high by exactly what makes every note fit', () => {
    const song = range('D3', 'A4');
    const notes = scale('D3', 'A4');
    const original = fitSong(notes, song, singer, 0);
    expect(verdictOf(original)).toBe('no');
    expect(original.octave).toBe(0);
    expect(original.outside.map((o) => o.midi)).toEqual([65, 66, 67, 68, 69]);
    expect(original.outside.every((o) => o.tooHigh)).toBe(true);
    expect(original.outside[0].firstMs).toBe((m('F4') - m('D3')) * 1000);
    const best = suggestKey(notes, song, singer);
    expect([best.shift, best.octave, best.outside]).toEqual([-5, 0, []]);
  });

  it('prefers singing an octave lower to changing a key that already fits that way', () => {
    const notes = scale('C4', 'B4');
    const song = range('C4', 'B4');
    const fit = fitSong(notes, song, singer, 0);
    expect([fit.octave, fit.outside.length]).toEqual([-12, 0]);
    expect(suggestKey(notes, song, singer)).toMatchObject({ shift: 0, octave: -12 });
  });

  it('leaves a comfortable song alone', () => {
    const notes = scale('C3', 'B3');
    expect(verdictOf(fitSong(notes, range('C3', 'B3'), singer, 0))).toBe('yes');
    expect(suggestKey(notes, range('C3', 'B3'), singer).shift).toBe(0);
  });

  it('says so when no key can fit, and still finds the closest', () => {
    const wide = range('A2', 'A4');
    const best = suggestKey(scale('A2', 'A4'), wide, singer);
    expect(best.outside.length).toBe(m('A4') - m('A2') - (singer.high - singer.low));
    expect(Math.abs(best.shift)).toBeLessThanOrEqual(6);
  });

  it('weighs notes by how long they are sung', () => {
    // One passing high note: almost, not no.
    const notes = [...scale('C3', 'B3'), note('F4', 30000, 400)];
    expect(verdictOf(fitSong(notes, range('C3', 'F4'), singer, 0))).toBe('almost');
  });

  it('counts a corrected end even if the app never heard it, and drops notes beyond it', () => {
    const notes = scale('C3', 'B3');
    const fit = fitSong(notes, range('C3', 'G4'), singer, 0);
    expect(fit.outside).toEqual([{ midi: m('G4'), tooHigh: true, ms: 0, firstMs: null }]);
    expect(fitSong([...notes, note('A5', 40000, 3000)], range('C3', 'B3'), singer, 0).outside).toEqual([]);
  });

  it('formats times', () => {
    expect([formatTime(0), formatTime(67.9), formatTime(600)]).toEqual(['0:00', '1:07', '10:00']);
  });
});
