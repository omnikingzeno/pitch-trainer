import { describe, expect, it } from 'vitest';
import { hzToAbsCents, midiToHz, noteNameToMidi } from '../src/audio/pitchMath';
import { RangeFinder, VOICE_TYPES, closestVoiceTypes, formatSpan, isVoiceType, practiceNotes } from '../src/audio/vocalRange';
import { MAX_VOCAL_RANGES, defaultProgress, latestVocalRange, parseProgress, withVocalRange, withVocalRangeEdit } from '../src/state/progressStore';
import { dbToGain } from './helpers/signals';
import { synthVoice, track, type VoiceSpec } from './helpers/voice';

const SR = 48000;
const m = noteNameToMidi;

/** Sing through the real pipeline and return the finder afterwards. */
function sing(spec: Partial<VoiceSpec> & { baseHz: number }, finder = new RangeFinder()): RangeFinder {
  const samples = synthVoice({ sampleRate: SR, seconds: 2.3, ...spec });
  for (const row of track(samples, SR)) finder.update(row.pitch);
  return finder;
}

/** Join sung notes with a short breath between them, into one recording. */
function melody(notes: { hz: number; seconds: number }[]): Float32Array {
  const parts = notes.map((n) => synthVoice({ sampleRate: SR, seconds: n.seconds + 0.4, baseHz: n.hz, leadMs: 400, vibratoCents: 15 }));
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe('RangeFinder on the real pipeline', () => {
  for (const name of ['E1', 'E2', 'A3', 'C5', 'C6', 'C7']) {
    it(`counts a held ${name}`, () => {
      expect(sing({ baseHz: midiToHz(m(name)) }).notes).toEqual([m(name)]);
    });
  }

  it('counts a low note whose fundamental the phone mic barely hears', () => {
    const f = sing({ baseHz: midiToHz(m('E2')), harmonics: [dbToGain(-20), 1, 0.8, 0.6, 0.45, 0.3] });
    expect(f.notes).toEqual([m('E2')]);
  });

  it('names a note with wide vibrato by its centre', () => {
    expect(sing({ baseHz: midiToHz(m('G4')), vibratoCents: 80, vibratoHz: 5.5 }).notes).toEqual([m('G4')]);
  });

  it('ignores a squeak that is too short', () => {
    expect(sing({ baseHz: midiToHz(m('A5')), seconds: 0.3 + 0.9 }).notes).toEqual([]);
  });

  it('ignores a slide, however long', () => {
    // Two octaves in 6 s: 4 semitones a second.
    expect(sing({ baseHz: midiToHz(m('A2')), seconds: 6.3, offsetCents: (t) => (Math.max(0, t) / 6000) * 2400 }).notes).toEqual([]);
  });

  it('stays silent on room noise', () => {
    const f = new RangeFinder();
    for (const row of track(synthVoice({ sampleRate: SR, seconds: 3, baseHz: 200, leadMs: 1e9, noiseAmplitude: 0.003 }), SR)) {
      expect(f.update(row.pitch).added).toBeNull();
    }
    expect(f.low).toBeNull();
  });

  it('collects stepped notes in order, once each, and reports the range', () => {
    const seq = ['A3', 'G3', 'F3', 'G3', 'A3', 'B3', 'C#4'];
    const f = new RangeFinder();
    const added: number[] = [];
    for (const row of track(melody(seq.map((n) => ({ hz: midiToHz(m(n)), seconds: 1.6 }))), SR)) {
      const r = f.update(row.pitch);
      if (r.added !== null) added.push(r.added);
      expect(r.progress).toBeGreaterThanOrEqual(0);
      expect(r.progress).toBeLessThanOrEqual(1);
    }
    expect(added).toEqual(['A3', 'G3', 'F3', 'B3', 'C#4'].map(m));
    expect([f.low, f.high]).toEqual([m('F3'), m('C#4')]);
    expect(f.undo()).toBe(m('C#4'));
    expect(f.high).toBe(m('B3'));
    f.reset();
    expect(f.notes).toEqual([]);
    expect(f.undo()).toBeNull();
  });

  it('names notes at the chosen concert pitch', () => {
    // 453 Hz is A4 (+50¢, nearer A♯4) at 440, but plainly A4 at 450.
    expect(sing({ baseHz: 454 }, new RangeFinder(440)).notes).toEqual([m('A#4')]);
    expect(sing({ baseHz: 454 }, new RangeFinder(450)).notes).toEqual([m('A4')]);
  });

  it('is silent when nothing is sung', () => {
    const r = new RangeFinder().update({
      timestampMs: 0, active: false, inGrace: false, noteOnsetMs: null, displayAbsCents: null, scoringAbsCents: null, settling: false, justSettled: false,
    });
    expect(r).toEqual({ liveMidi: null, progress: 0, added: null });
    // While settling, the live note shows but nothing counts yet.
    const s = new RangeFinder().update({
      timestampMs: 0, active: true, inGrace: false, noteOnsetMs: 0, displayAbsCents: hzToAbsCents(220), scoringAbsCents: null, settling: true, justSettled: false,
    });
    expect(s).toEqual({ liveMidi: m('A3'), progress: 0, added: null });
  });
});

describe('describing a range', () => {
  it('matches each voice type’s own range to that type', () => {
    for (const [id, v] of Object.entries(VOICE_TYPES)) {
      expect(closestVoiceTypes(m(v.low), m(v.high))[0]).toBe(id);
      expect(isVoiceType(id)).toBe(true);
    }
    expect(isVoiceType('mine')).toBe(false);
    expect(isVoiceType('toString')).toBe(false);
  });

  it('gives two types on a near tie and none for a narrow range', () => {
    expect(closestVoiceTypes(m('A2'), m('E4')).sort()).toEqual(['baritone', 'bass']);
    expect(closestVoiceTypes(m('A3'), m('G#4'))).toEqual([]);
  });

  it('formats the span', () => {
    expect(formatSpan(1)).toBe('1 semitone');
    expect(formatSpan(11)).toBe('11 semitones');
    expect(formatSpan(12)).toBe('1 octave');
    expect(formatSpan(19)).toBe('1 octave and 7 semitones');
    expect(formatSpan(25)).toBe('2 octaves and 1 semitone');
  });

  it('keeps practice notes inside the range, even a tiny one', () => {
    expect(practiceNotes(45, 64)).toEqual({ low: 47, high: 60 });
    for (let span = 1; span < 40; span++) {
      const p = practiceNotes(50, 50 + span);
      expect(p.low).toBeLessThanOrEqual(p.high);
      expect(p.low).toBeGreaterThanOrEqual(50);
      expect(p.high).toBeLessThanOrEqual(50 + span);
    }
  });
});

describe('saved vocal ranges', () => {
  const rec = (i: number) => ({ at: `2026-12-25T00:00:${String(i).padStart(2, '0')}Z`, low: 45, high: 64, breakMidi: null });

  it('saves, edits, deletes and caps results', () => {
    let p = withVocalRange(withVocalRange(defaultProgress(), rec(1)), { ...rec(2), high: 66 });
    expect(latestVocalRange(p)?.high).toBe(66);
    p = withVocalRangeEdit(p, rec(2).at, { breakMidi: 60 });
    expect(latestVocalRange(p)?.breakMidi).toBe(60);
    expect(parseProgress(JSON.stringify(p)).vocalRanges).toEqual(p.vocalRanges);
    p = withVocalRangeEdit(p, rec(2).at, null);
    expect(p.vocalRanges).toEqual([rec(1)]);
    for (let i = 0; i < MAX_VOCAL_RANGES + 5; i++) p = withVocalRange(p, rec(i));
    expect(p.vocalRanges).toHaveLength(MAX_VOCAL_RANGES);
  });

  it('drops malformed results and loads documents saved before the feature', () => {
    const { vocalRanges: _none, ...older } = defaultProgress();
    expect(parseProgress(JSON.stringify(older)).vocalRanges).toEqual([]);
    const bad = [rec(1), { ...rec(2), low: 70 }, { ...rec(3), high: 'x' }, null, { ...rec(4), breakMidi: 90 }];
    expect(parseProgress(JSON.stringify({ ...older, vocalRanges: bad })).vocalRanges).toEqual([rec(1), rec(4)]);
  });
});
