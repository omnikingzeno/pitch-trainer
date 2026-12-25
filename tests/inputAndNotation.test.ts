import { describe, expect, it } from 'vitest';
import { CHORD_BY_ID, CHORD_QUALITIES, voiceChord } from '../src/audio/chords';
import { MidiGestures, CLUSTER_MS, chordFromNotes, degreeFromNote, intervalFromNotes, parseMidiMessage } from '../src/audio/midiInput';
import { formatMidi, formatMidiLong, formatSpelled, sargamOf } from '../src/audio/notation';
import { SCALE_STEPS, degreeSyllable, keyName } from '../src/audio/noteInKey';
import { quizKeyAction } from '../src/components/QuizCard';
import { createPitchStore, forEachRecent, type PitchSnapshot } from '../src/state/pitchStore';
import { defaultProgress, parseProgress } from '../src/state/progressStore';

describe('notation', () => {
  it('Western and fixed-do solfège names with octaves', () => {
    expect(formatMidi(57)).toBe('A3');
    expect(formatMidi(61)).toBe('C♯4');
    expect(formatMidi(57, { notation: 'solfege', saPc: 0 })).toBe('La3');
    expect(formatMidi(70, { notation: 'solfege', saPc: 0 })).toBe('La♯4');
    expect(formatMidi(71, { notation: 'solfege', saPc: 0 })).toBe('Si4');
    expect(formatSpelled('Bb', { notation: 'solfege', saPc: 0 })).toBe('Si♭');
    expect(formatSpelled('F#')).toBe('F♯');
  });

  it('sargam is relative to Sa with octave dots and komal/tivra names', () => {
    const sa = (saPc: number) => ({ notation: 'sargam' as const, saPc });
    expect(formatMidi(60, sa(0))).toBe('Sa');
    expect(formatMidi(67, sa(0))).toBe('Pa');
    expect(formatMidi(66, sa(0))).toBe('Ma♯');
    expect(formatMidiLong(66, sa(0))).toBe('tivra Ma');
    expect(formatMidiLong(63, sa(0))).toBe('komal Ga');
    expect(formatMidi(55, sa(0))).toBe('P̣a'); // mandra Pa: dot below
    expect(formatMidiLong(55, sa(0))).toBe('mandra Pa');
    expect(formatMidi(72, sa(0))).toBe('Ṡa'); // taar Sa: dot above
    // Sa = D: D4 is Sa, A4 is Pa, C♯4 is mandra Ni.
    expect(formatMidi(62, sa(2))).toBe('Sa');
    expect(formatMidi(69, sa(2))).toBe('Pa');
    expect(sargamOf(61, 2)).toEqual({ index: 11, octave: -1 });
  });

  it('key names and degree syllables follow the notation', () => {
    expect(keyName(2, 'major')).toBe('D major');
    expect(keyName(2, 'major', { notation: 'solfege', saPc: 0 })).toBe('Re major');
    expect(keyName(2, 'major', { notation: 'sargam', saPc: 0 })).toBe('Bilawal, Sa = D');
    expect(keyName(9, 'minor', { notation: 'sargam', saPc: 0 })).toBe('Asavari, Sa = A');
    expect(degreeSyllable('major', 5).short).toBe('Sol');
    expect(degreeSyllable('minor', 3, { notation: 'sargam', saPc: 0 })).toEqual({ short: 'Ga♭', long: 'komal Ga' });
    expect(degreeSyllable('major', 7, { notation: 'sargam', saPc: 0 }).short).toBe('Ni');
  });
});

describe('MIDI input', () => {
  it('parses note-on/off on any channel; velocity 0 is note-off', () => {
    expect(parseMidiMessage([0x90, 60, 100])).toEqual({ type: 'on', note: 60, velocity: 100 });
    expect(parseMidiMessage([0x93, 64, 1])).toMatchObject({ type: 'on', note: 64 });
    expect(parseMidiMessage([0x90, 60, 0])).toMatchObject({ type: 'off' });
    expect(parseMidiMessage([0x80, 60, 40])).toMatchObject({ type: 'off' });
    expect(parseMidiMessage([0xb0, 64, 127])).toBeNull(); // sustain pedal
    expect(parseMidiMessage([0xf8])).toBeNull(); // clock
  });

  it('groups notes into one / two / cluster gestures', () => {
    const got: number[][] = [];
    const one = new MidiGestures('one', (n) => got.push(n));
    one.noteOn(62, 0);
    const two = new MidiGestures('two', (n) => got.push(n));
    two.noteOn(60, 0);
    two.noteOn(60, 100); // repeated note restarts
    two.noteOn(67, 400);
    two.noteOn(48, 10_000);
    two.noteOn(55, 20_000); // too late: starts over
    const cluster = new MidiGestures('cluster', (n) => got.push(n));
    cluster.noteOn(60, 0);
    cluster.noteOn(67, 40);
    cluster.noteOn(64, 90);
    expect(cluster.dueAt).toBe(CLUSTER_MS);
    cluster.flush(CLUSTER_MS - 1);
    cluster.flush(CLUSTER_MS);
    expect(got).toEqual([[62], [60, 67], [60, 67, 64]]); // played order
  });

  it('resolves intervals, scale degrees and chords in any voicing', () => {
    expect(intervalFromNotes([60, 67])).toBe('7');
    expect(intervalFromNotes([72, 68])).toBe('4');
    expect(intervalFromNotes([60, 72])).toBe('12');
    expect(intervalFromNotes([60, 79])).toBe('7'); // compound 12th → 5th
    expect(intervalFromNotes([60, 60])).toBeNull();
    expect(degreeFromNote(69, 2, 'major')).toBe('5'); // A in D major
    expect(degreeFromNote(63, 0, 'minor')).toBe('3');
    expect(degreeFromNote(61, 0, 'major')).toBeNull();
    for (const q of CHORD_QUALITIES) {
      for (let inv = 0; inv < q.intervals.length; inv++) {
        const notes = voiceChord(57, q.intervals, inv);
        // Symmetric chords (aug, dim7) are the same set from any root.
        expect(chordFromNotes(notes), `${q.id} inv ${inv}`).toBe(q.id);
        expect(chordFromNotes([notes[0] - 12, ...notes.slice(1)]), `${q.id} doubled bass`).toBe(q.id);
      }
    }
    expect(chordFromNotes([60, 64])).toBeNull();
    expect(chordFromNotes([60, 61, 62])).toBeNull();
    expect(chordFromNotes([60, 64, 67], ['min'])).toBeNull();
    expect(CHORD_BY_ID.size).toBe(CHORD_QUALITIES.length);
  });
});

describe('keyboard shortcuts', () => {
  const key = (k: string, extra: Partial<Parameters<typeof quizKeyAction>[0]> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...extra });

  it('Space starts or replays, Enter starts or goes next, digits answer', () => {
    expect(quizKeyAction(key(' '), 'idle', 4)).toEqual({ kind: 'start' });
    expect(quizKeyAction(key(' '), 'asking', 4)).toEqual({ kind: 'replay' });
    expect(quizKeyAction(key('Enter'), 'answered', 4)).toEqual({ kind: 'start' });
    expect(quizKeyAction(key('Enter'), 'asking', 4)).toBeNull();
    expect(quizKeyAction(key('3'), 'asking', 4)).toEqual({ kind: 'choice', index: 2 });
    expect(quizKeyAction(key('0'), 'asking', 12)).toEqual({ kind: 'choice', index: 9 });
    expect(quizKeyAction(key('='), 'answered', 12)).toEqual({ kind: 'choice', index: 11 });
  });

  it('ignores keys while typing, with modifiers, out of range, or while loading', () => {
    expect(quizKeyAction(key('5'), 'asking', 4)).toBeNull();
    expect(quizKeyAction(key('1', { targetTag: 'SELECT' }), 'asking', 4)).toBeNull();
    expect(quizKeyAction(key('1', { targetTag: 'input' }), 'asking', 4)).toBeNull();
    expect(quizKeyAction(key('1', { editable: true }), 'asking', 4)).toBeNull();
    expect(quizKeyAction(key('1', { ctrlKey: true }), 'asking', 4)).toBeNull();
    expect(quizKeyAction(key(' ', { targetTag: 'BUTTON' }), 'asking', 4)).toBeNull(); // the button's own Space wins
    expect(quizKeyAction(key('1'), 'loading', 4)).toBeNull();
    expect(quizKeyAction(key('1'), 'idle', 4)).toBeNull();
  });
});

describe('pitch history ring buffer', () => {
  const snap = (t: number, display: number | null, score: number | null) =>
    ({ output: { frame: { timestampMs: t, isClipping: false } }, score: { displayErrorCents: display, scoreErrorCents: score } }) as unknown as PitchSnapshot;

  it('keeps the newest entries in order and NaN for silence', () => {
    const store = createPitchStore(4);
    for (let i = 0; i < 6; i++) store.push(snap(i * 10, i === 4 ? null : i, i));
    const seen: [number, number][] = [];
    forEachRecent(store.history, 0, (t, d) => seen.push([t, d]));
    expect(seen.map(([t]) => t)).toEqual([20, 30, 40, 50]);
    expect(Number.isNaN(seen[2][1])).toBe(true);
    const recent: number[] = [];
    forEachRecent(store.history, 35, (t) => recent.push(t));
    expect(recent).toEqual([40, 50]);
    store.reset();
    forEachRecent(store.history, 0, () => {
      throw new Error('should be empty');
    });
  });
});

describe('general preferences', () => {
  it('defaults to Western, Sa = C, A4 = 440 and validates stored values', () => {
    expect(defaultProgress().settings.general).toEqual({ notation: 'western', saPc: 0, a4Hz: 440, splitter: 'auto', voiceDelayMs: 0 });
    const ok = parseProgress(JSON.stringify({ version: 1, settings: { general: { notation: 'sargam', saPc: 7, a4Hz: 442, splitter: 'quick', voiceDelayMs: 120 } } }));
    expect(ok.settings.general).toEqual({ notation: 'sargam', saPc: 7, a4Hz: 442, splitter: 'quick', voiceDelayMs: 120 });
    const bad = parseProgress(JSON.stringify({ version: 1, settings: { general: { notation: 'klingon', saPc: 12, a4Hz: 466, splitter: 'other', voiceDelayMs: 9000 } } }));
    expect(bad.settings.general).toEqual({ notation: 'western', saPc: 0, a4Hz: 440, splitter: 'auto', voiceDelayMs: 0 });
  });

  it('SCALE_STEPS sanity for the degree tests', () => {
    expect(SCALE_STEPS.major[4]).toBe(7);
  });
});
