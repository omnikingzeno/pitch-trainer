import { describe, expect, it } from 'vitest';
import { PitchTracker, SETTLE_MS, isOctaveJump } from '../src/audio/pitchTracker';
import { hzToAbsCents } from '../src/audio/pitchMath';
import { synthVoice, track, type TrackedRow } from './helpers/voice';

const SR = 48000;
const A4 = 440;
const RATES = [5, 6, 7];
const PHASES = [0, 45, 90, 135, 180, 270];

function settledRow(rows: TrackedRow[]): TrackedRow {
  const r = rows.find((x) => x.pitch.justSettled);
  if (!r) throw new Error('note never settled');
  return r;
}

describe('400 ms fixed settle + trailing 170 ms mean seed', () => {
  for (const scoop of [
    { ms: 0, cents: 0 },
    { ms: 100, cents: 200 },
    { ms: 150, cents: 200 },
  ]) {
    for (const rate of RATES) {
      it(`seeds within ±10¢ of 440 Hz for ${rate} Hz ±50¢ vibrato, all phases, scoop ${scoop.ms} ms`, () => {
        for (const phase of PHASES) {
          const rows = track(
            synthVoice({
              sampleRate: SR,
              seconds: 1.2,
              baseHz: A4,
              vibratoCents: 50,
              vibratoHz: rate,
              vibratoPhaseDeg: phase,
              scoopMs: scoop.ms,
              scoopCents: scoop.cents,
            }),
            SR,
          );
          const s = settledRow(rows);
          const label = `rate ${rate} phase ${phase}`;
          expect(Math.abs(s.pitch.scoringAbsCents!), label).toBeLessThanOrEqual(10);
          // Retroactive credit: the streak starts from note onset.
          const elapsed = s.frame.timestampMs - s.pitch.noteOnsetMs!;
          expect(elapsed, label).toBeGreaterThanOrEqual(SETTLE_MS);
          expect(s.score.status, label).toBe('in-tune');
          expect(s.score.holdMs, label).toBeCloseTo(elapsed, 6);
        }
      });
    }
  }

  it('does not credit the settle window when the seed lands outside the tolerance', () => {
    const rows = track(synthVoice({ sampleRate: SR, seconds: 1.2, baseHz: A4 * 2 ** (40 / 1200) }), SR);
    const s = settledRow(rows);
    expect(s.score.status).toBe('sharp');
    expect(s.score.holdMs).toBe(0);
  });

  it('keeps the display needle responsive during the settle window', () => {
    const rows = track(synthVoice({ sampleRate: SR, seconds: 0.8, baseHz: A4 }), SR);
    const firstActive = rows.find((r) => r.pitch.active)!;
    expect(firstActive.pitch.displayAbsCents).not.toBeNull();
    expect(firstActive.pitch.scoringAbsCents).toBeNull();
    expect(firstActive.score.status).toBe('settling');
  });
});

describe('1.5 Hz Butterworth vibrato centring', () => {
  for (const rate of RATES) {
    it(`residual wobble at ${rate} Hz ±50¢ vibrato stays small after settling`, () => {
      const rows = track(synthVoice({ sampleRate: SR, seconds: 3, baseHz: A4, vibratoCents: 50, vibratoHz: rate }), SR);
      const settledAt = settledRow(rows).frame.timestampMs;
      const tail = rows.filter((r) => r.pitch.scoringAbsCents !== null && r.frame.timestampMs > settledAt + 300);
      expect(tail.length).toBeGreaterThan(150);
      const worst = Math.max(...tail.map((r) => Math.abs(r.pitch.scoringAbsCents!)));
      expect(worst).toBeLessThan(rate === 6 ? 4 : 5);
      // The streak survives the whole vibrato note.
      expect(tail.every((r) => r.score.status === 'in-tune')).toBe(true);
    });
  }
});

describe('raw-PCM glitches', () => {
  const base = { sampleRate: SR, seconds: 2.5, baseHz: A4, vibratoCents: 50, vibratoHz: 6 };

  it('a 20 ms broadband click neither moves the score nor resets the streak', () => {
    const x = synthVoice(base);
    const at = Math.round(SR * 1.6);
    let seed = 42;
    for (let i = 0; i < SR * 0.02; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      x[at + i] += 0.8 * (seed / 2 ** 32 - 0.5) * 2;
    }
    const rows = track(x, SR);
    // Baseline wobble is ≈ ±2.5¢; the click adds a few cents but never resets the streak.
    assertSteadyStreak(rows, 10);
  });

  it('a 40 ms octave burst never surfaces as an octave reading or resets the streak', () => {
    const x = synthVoice(base);
    const burst = synthVoice({ ...base, baseHz: 2 * A4, leadMs: 0, seconds: 0.04 });
    x.set(burst, Math.round(SR * 1.6));
    const rows = track(x, SR);
    for (const r of rows) {
      if (r.pitch.displayAbsCents !== null) expect(Math.abs(r.pitch.displayAbsCents)).toBeLessThan(150);
    }
    // The spliced burst biases ~6 frames by ≈ +40¢; the 1.5 Hz filter keeps the
    // score inside the Standard ±20¢ zone.
    assertSteadyStreak(rows, 20);
  });

  it('a 150 ms dropout inside graceMs freezes the filter and keeps the streak', () => {
    const x = synthVoice({ ...base, vibratoCents: 0 });
    const from = Math.round(SR * 1.6);
    for (let i = from; i < from + SR * 0.15; i++) x[i] = 0;
    const rows = track(x, SR);
    const graced = rows.filter((r) => r.pitch.inGrace);
    expect(graced.length).toBeGreaterThan(0);
    const firstGrace = rows.indexOf(graced[0]);
    const before = rows[firstGrace - 1];
    for (const g of graced) {
      expect(g.pitch.scoringAbsCents).toBe(before.pitch.scoringAbsCents);
      expect(g.score.holdMs).toBe(before.score.holdMs);
    }
    assertSteadyStreak(rows, 3);
  });

  it('a 500 ms dropout ends the note and re-settles on the next one', () => {
    const x = synthVoice({ ...base, vibratoCents: 0 });
    const from = Math.round(SR * 1.3);
    for (let i = from; i < from + SR * 0.5; i++) x[i] = 0;
    const rows = track(x, SR);
    expect(rows.filter((r) => r.pitch.justSettled)).toHaveLength(2);
    const silent = rows.find((r, i) => i > 0 && !r.pitch.active && rows[i - 1].pitch.active)!;
    expect(silent.score.holdMs).toBe(0);
    expect(silent.score.status).toBe('silent');
  });
});

describe('step lock-in lag budget', () => {
  it('reaches the new pitch within the 300 ms budget after a 100¢ step', () => {
    const stepAtMs = 1500;
    const rows = track(
      synthVoice({ sampleRate: SR, seconds: 3, baseHz: A4, offsetCents: (t) => (t >= stepAtMs ? 100 : 0) }),
      SR,
    );
    // Audio time of the step on the frame clock (leadMs = 300).
    const stepClockMs = 300 + stepAtMs;
    const half = rows.find((r) => r.frame.timestampMs > stepClockMs && r.pitch.scoringAbsCents! >= 50)!;
    const inZone = rows.find((r) => r.frame.timestampMs > stepClockMs && r.pitch.scoringAbsCents! >= 80)!;
    // Analysis-window centre lags the frame clock by windowMs / 2.
    const lag = (r: TrackedRow) => r.frame.timestampMs - r.frame.windowMs / 2 - stepClockMs;
    expect(lag(half)).toBeLessThanOrEqual(200);
    expect(lag(inZone)).toBeLessThanOrEqual(300);
  });
});

describe('hop-size switching', () => {
  it('recomputes the 1.5 Hz coefficients and keeps the scoring path continuous (512 → 1024)', () => {
    const rows = track(synthVoice({ sampleRate: SR, seconds: 3, baseHz: A4, vibratoCents: 30, vibratoHz: 6 }), SR, {
      switchHopAtFrame: { frame: SR * 1.5, hopSize: 1024 },
    });
    const scored = rows.filter((r) => r.pitch.scoringAbsCents !== null);
    expect(scored.some((r) => r.frame.hopSize === 1024)).toBe(true);
    for (let i = 1; i < scored.length; i++) {
      expect(Math.abs(scored[i].pitch.scoringAbsCents! - scored[i - 1].pitch.scoringAbsCents!)).toBeLessThan(2);
    }
    const tail = scored.filter((r) => r.frame.hopSize === 1024 && r.frame.timestampMs > 2200);
    expect(Math.max(...tail.map((r) => Math.abs(r.pitch.scoringAbsCents!)))).toBeLessThan(4);
  });
});

describe('PitchTracker unit behaviour', () => {
  it('flags only near-octave jumps', () => {
    expect(isOctaveJump(1200)).toBe(true);
    expect(isOctaveJump(-1150)).toBe(true);
    expect(isOctaveJump(2400)).toBe(true);
    expect(isOctaveJump(700)).toBe(false);
    expect(isOctaveJump(1400)).toBe(false);
  });

  it('rejects 125 ms of octave-error frames (40 ms burst + window overlap)', () => {
    const t = new PitchTracker({ sampleRate: SR });
    const hop = (512 / SR) * 1000;
    let ms = 0;
    for (; ms < 800; ms += hop) t.update(ms, true, 440);
    const before = t.output.scoringAbsCents;
    const burstEnd = ms + 125;
    for (; ms < burstEnd; ms += hop) {
      const p = t.update(ms, true, 880);
      expect(p.active).toBe(true);
      expect(p.inGrace).toBe(true);
      expect(p.displayAbsCents!).toBeLessThan(100);
      expect(p.scoringAbsCents).toBe(before);
    }
    const after = t.update(ms, true, 440);
    expect(after.inGrace).toBe(false);
    expect(after.noteOnsetMs).toBe(0);
  });

  it('accepts a sustained real octave change after octaveConfirmMs and restarts the note there', () => {
    const t = new PitchTracker({ sampleRate: SR });
    const hop = (512 / SR) * 1000;
    let ms = 0;
    for (; ms < 600; ms += hop) t.update(ms, true, 220);
    const jumpAt = ms;
    let accepted = -1;
    for (; ms < 1200; ms += hop) {
      const p = t.update(ms, true, 440);
      if (accepted < 0 && p.displayAbsCents !== null && Math.abs(p.displayAbsCents - hzToAbsCents(440)) < 1) accepted = ms;
    }
    expect(accepted - jumpAt).toBeGreaterThanOrEqual(t.octaveConfirmMs);
    expect(accepted - jumpAt).toBeLessThan(t.graceMs);
    expect(t.output.active).toBe(true);
    expect(t.output.noteOnsetMs).toBeCloseTo(jumpAt, 6);
  });

  it('enforces octaveConfirmMs < graceMs', () => {
    for (const sampleRate of [44100, 48000]) {
      const t = new PitchTracker({ sampleRate });
      expect(t.octaveConfirmMs).toBeLessThan(t.graceMs);
    }
  });
});

function assertSteadyStreak(rows: TrackedRow[], maxDevCents: number): void {
  const settledIdx = rows.findIndex((r) => r.pitch.justSettled);
  expect(settledIdx).toBeGreaterThan(0);
  // From 300 ms after settling until the note ends, the streak never resets.
  const startMs = rows[settledIdx].frame.timestampMs + 300;
  const body = rows.filter((r) => r.frame.timestampMs >= startMs && r.pitch.active);
  expect(body.length).toBeGreaterThan(50);
  for (let i = 1; i < body.length; i++) {
    expect(body[i].score.holdMs, `t=${body[i].frame.timestampMs.toFixed(0)}`).toBeGreaterThanOrEqual(body[i - 1].score.holdMs);
    expect(Math.abs(body[i].pitch.scoringAbsCents!)).toBeLessThanOrEqual(maxDevCents);
  }
}
