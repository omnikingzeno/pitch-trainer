import { describe, expect, it } from 'vitest';
import { hzToAbsCents, midiToHz, noteNameToMidi } from '../src/audio/pitchMath';
import type { TrackedPitch } from '../src/audio/pitchTracker';
import { INSTRUMENTS, SWITCH_MARGIN_CENTS, TUNER_IN_TUNE_CENTS, Tuner, instrumentStrings, isInstrumentId } from '../src/audio/tuner';
import { defaultProgress, parseProgress } from '../src/state/progressStore';
import { synthVoice, track } from './helpers/voice';

const SR = 48000;
const m = noteNameToMidi;

/** A settled, steady tracked pitch at `hz` (needle and scoring agree). */
function at(hz: number, opts: { settling?: boolean; needleHz?: number } = {}): TrackedPitch {
  const abs = hzToAbsCents(hz);
  return {
    timestampMs: 0,
    active: true,
    inGrace: false,
    noteOnsetMs: 0,
    displayAbsCents: hzToAbsCents(opts.needleHz ?? hz),
    scoringAbsCents: opts.settling ? null : abs,
    settling: !!opts.settling,
    justSettled: false,
  };
}

const SILENT: TrackedPitch = {
  timestampMs: 0,
  active: false,
  inGrace: false,
  noteOnsetMs: null,
  displayAbsCents: null,
  scoringAbsCents: null,
  settling: false,
  justSettled: false,
};

/** `cents` away from a MIDI note at concert pitch a4. */
const off = (midi: number, cents: number, a4 = 440) => midiToHz(midi + cents / 100, a4);

describe('Tuner (chromatic)', () => {
  it('names the nearest note and the signed cents', () => {
    const t = new Tuner();
    const r = t.update(at(off(m('A3'), 12)));
    expect(r.targetMidi).toBe(m('A3'));
    expect(r.cents).toBeCloseTo(12, 6);
    expect(r.hz).toBeCloseTo(off(m('A3'), 12), 6);
    expect(r.status).toBe('sharp');
    expect(new Tuner().update(at(off(m('E2'), -20))).status).toBe('flat');
  });

  it(`calls ±${TUNER_IN_TUNE_CENTS}¢ in tune`, () => {
    const t = new Tuner();
    expect(t.update(at(off(m('E4'), TUNER_IN_TUNE_CENTS - 0.1))).status).toBe('in-tune');
    expect(t.update(at(off(m('E4'), -TUNER_IN_TUNE_CENTS + 0.1))).status).toBe('in-tune');
    expect(t.update(at(off(m('E4'), TUNER_IN_TUNE_CENTS + 0.5))).status).toBe('sharp');
  });

  it('is silent when no note is playing', () => {
    const r = new Tuner().update(SILENT);
    expect(r).toMatchObject({ status: 'silent', targetMidi: null, cents: null, needleCents: null });
  });

  it('keeps the current note near the boundary instead of flickering', () => {
    const t = new Tuner();
    expect(t.update(at(off(m('A3'), 40))).targetMidi).toBe(m('A3'));
    // 55¢ sharp of A3 is nearer A♯3, but not by the switch margin: stay on A3.
    expect(t.update(at(off(m('A3'), 55))).targetMidi).toBe(m('A3'));
    expect(t.update(at(off(m('A3'), 50 + SWITCH_MARGIN_CENTS / 2 - 1))).cents).toBeGreaterThan(50);
    // Clearly past the margin: switch.
    expect(t.update(at(off(m('A3'), 50 + SWITCH_MARGIN_CENTS / 2 + 1))).targetMidi).toBe(m('A#3'));
    // And it does not flick straight back.
    expect(t.update(at(off(m('A3'), 45))).targetMidi).toBe(m('A#3'));
    expect(t.update(at(off(m('A3'), 35))).targetMidi).toBe(m('A3'));
  });

  it('follows the concert pitch setting', () => {
    const t = new Tuner({ a4Hz: 442 });
    const r = t.update(at(442));
    expect(r.targetMidi).toBe(m('A4'));
    expect(r.targetHz).toBeCloseTo(442, 6);
    expect(Math.abs(r.cents!)).toBeLessThan(1e-6);
    // 440 Hz is ~7.9¢ flat of A4 = 442.
    expect(t.update(at(440)).cents).toBeCloseTo(1200 * Math.log2(440 / 442), 6);
  });

  it('uses the steady pitch for the reading and the raw pitch for the needle', () => {
    const r = new Tuner().update(at(off(m('D3'), 2), { needleHz: off(m('D3'), 14) }));
    expect(r.cents).toBeCloseTo(2, 6);
    expect(r.needleCents).toBeCloseTo(14, 6);
    expect(r.status).toBe('in-tune');
    // While the tracker is still settling there is no smoothed pitch: the needle pitch is used.
    expect(new Tuner().update(at(off(m('D3'), 14), { settling: true })).cents).toBeCloseTo(14, 6);
  });
});

describe('Tuner (instruments)', () => {
  it('has well-formed presets', () => {
    for (const [id, inst] of Object.entries(INSTRUMENTS)) {
      expect(isInstrumentId(id)).toBe(true);
      if (!inst.strings) continue;
      const mids = instrumentStrings(id as keyof typeof INSTRUMENTS)!;
      expect(mids).toHaveLength(inst.strings.length);
      for (const x of mids) expect(Number.isInteger(x)).toBe(true);
    }
    expect(instrumentStrings('guitar')).toEqual(['E2', 'A2', 'D3', 'G3', 'B3', 'E4'].map(m));
    expect(instrumentStrings('chromatic')).toBeNull();
    expect(isInstrumentId('banjo')).toBe(false);
    expect(isInstrumentId('toString')).toBe(false);
  });

  it('tunes to the nearest string, even when far off', () => {
    const t = new Tuner({ candidates: instrumentStrings('guitar') });
    // A low E string tuned down to D2 is still the low E string, 200¢ flat.
    const r = t.update(at(off(m('E2'), -200)));
    expect(r.targetMidi).toBe(m('E2'));
    expect(r.cents).toBeCloseTo(-200, 6);
    expect(r.status).toBe('flat');
    expect(new Tuner({ candidates: instrumentStrings('guitar') }).update(at(off(m('B3'), 30))).targetMidi).toBe(m('B3'));
  });

  it('can be locked to one string', () => {
    const t = new Tuner({ candidates: instrumentStrings('violin'), locked: m('D4') });
    const r = t.update(at(off(m('A4'), 0)));
    expect(r.targetMidi).toBe(m('D4'));
    expect(r.cents).toBeCloseTo(700, 6);
    t.configure({ locked: null });
    expect(t.update(at(off(m('A4'), 0))).targetMidi).toBe(m('A4'));
  });

  it('drops a target that is not a string of the new instrument', () => {
    const t = new Tuner();
    expect(t.update(at(off(m('C#3'), 0))).targetMidi).toBe(m('C#3'));
    t.configure({ candidates: instrumentStrings('cello') });
    // Cello strings are C2 G2 D3 A3: C♯3 is nearest the D string.
    expect(t.update(at(off(m('C#3'), 0))).targetMidi).toBe(m('D3'));
  });
});

describe('Tuner on the real pipeline', () => {
  /** Plucked-string-like tone: bright harmonics, exponential decay. */
  function pluck(hz: number, seconds = 2.5): Float32Array {
    const x = synthVoice({ sampleRate: SR, seconds, baseHz: hz, harmonics: [1, 0.8, 0.6, 0.45, 0.3, 0.2], amplitude: 0.5 });
    const lead = 0.3 * SR;
    for (let i = lead; i < x.length; i++) x[i] *= Math.exp(-(i - lead) / SR / 1.2);
    return x;
  }

  function readings(samples: Float32Array, tuner: Tuner) {
    return track(samples, SR).map((row) => ({ t: row.frame.timestampMs, r: tuner.update(row.pitch) }));
  }

  const cases: [string, keyof typeof INSTRUMENTS, number][] = [
    ['E1', 'bass', 6],
    ['E2', 'guitar', -9],
    ['A2', 'guitar', 0],
    ['G3', 'violin', 15],
    ['E5', 'violin', -4],
  ];
  for (const [name, inst, cents] of cases) {
    it(`reads a plucked ${name} ${cents >= 0 ? '+' : ''}${cents}¢ (${inst})`, () => {
      const target = m(name);
      const rows = readings(pluck(off(target, cents)), new Tuner({ candidates: instrumentStrings(inst) }));
      // After the 400 ms settle, every voiced reading names the right string within ~2¢.
      const settled = rows.filter((x) => x.t > 300 + 600 && x.r.status !== 'silent');
      expect(settled.length).toBeGreaterThan(50);
      for (const { r } of settled) {
        expect(r.targetMidi).toBe(target);
        expect(Math.abs(r.cents! - cents)).toBeLessThan(2.5);
      }
      const expected = Math.abs(cents) <= TUNER_IN_TUNE_CENTS ? 'in-tune' : cents < 0 ? 'flat' : 'sharp';
      expect(settled.every(({ r }) => r.status === expected)).toBe(true);
    });
  }
});

describe('Tuner settings', () => {
  it('defaults to chromatic and keeps a saved instrument', () => {
    expect(defaultProgress().settings.tuner).toEqual({ instrument: 'chromatic' });
    const doc = { ...defaultProgress(), settings: { ...defaultProgress().settings, tuner: { instrument: 'cello' } } };
    expect(parseProgress(JSON.stringify(doc)).settings.tuner.instrument).toBe('cello');
  });

  it('falls back to chromatic on a missing or malformed value', () => {
    const d = defaultProgress();
    const { tuner: _drop, ...older } = d.settings;
    expect(parseProgress(JSON.stringify({ ...d, settings: older })).settings.tuner.instrument).toBe('chromatic');
    const bad = { ...d, settings: { ...d.settings, tuner: { instrument: '<script>' } } };
    expect(parseProgress(JSON.stringify(bad)).settings.tuner.instrument).toBe('chromatic');
  });
});
