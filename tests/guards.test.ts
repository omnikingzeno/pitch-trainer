import { describe, expect, it } from 'vitest';
import { HUM_CONFIRM_MS, HUM_RECONFIRM_MS, MainsHumGuard } from '../src/audio/noiseTracker';
import { harmonicTone } from './helpers/signals';
import { synthVoice, track } from './helpers/voice';

const SR = 48000;

/** Mains hum with harmonics, in an otherwise silent room. */
function hum(base: 50 | 60, seconds: number): Float32Array {
  // Fundamental strongest, as with a ground loop: 50 + 100 + 150 Hz (or 60/120/180).
  const x = harmonicTone(SR, base, seconds, [0.02, 0.008, 0.004]);
  let seed = 7;
  for (let i = 0; i < x.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    x[i] += 2e-4 * (seed / 2 ** 32 - 0.5);
  }
  return x;
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function silence(seconds: number): Float32Array {
  const x = new Float32Array(Math.round(SR * seconds));
  let seed = 3;
  for (let i = 0; i < x.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    x[i] = 2e-4 * (seed / 2 ** 32 - 0.5);
  }
  return x;
}

describe('mains-hum stationarity guard', () => {
  for (const base of [50, 60] as const) {
    it(`suppresses ${base} Hz hum (+ harmonics) after ~1.5 s and folds it into the noise floor`, () => {
      const rows = track(concat(silence(0.5), hum(base, 4)), SR);
      const gated = rows.filter((r) => r.frame.timestampMs > 500 && r.frame.frequencyHz > 0 && r.frame.clarity > 0.9);
      expect(gated.length).toBeGreaterThan(100); // the hum really does pass the clarity gate
      const firstVoiced = rows.find((r) => r.pitch.active)!;
      const firstSuppressed = rows.find((r) => r.suppressedBy === 'hum')!;
      const delay = firstSuppressed.frame.timestampMs - firstVoiced.frame.timestampMs;
      expect(delay).toBeGreaterThanOrEqual(HUM_CONFIRM_MS);
      expect(delay).toBeLessThan(HUM_CONFIRM_MS + 100);
      const after = rows.filter((r) => r.frame.timestampMs > firstSuppressed.frame.timestampMs + 250);
      // Once its level is folded into the noise floor the gate itself rejects the
      // hum, so frames are either still flagged as hum or simply unvoiced.
      expect(after.every((r) => !r.pitch.active && (r.suppressedBy === 'hum' || !r.gateVoiced))).toBe(true);
      expect(after.at(-1)!.noiseFloorRms).toBeGreaterThan(rows[20].noiseFloorRms * 5);
    });
  }

  it('re-suppresses a returning cached hum bucket within ~200 ms', () => {
    const rows = track(concat(silence(0.5), hum(50, 2.5), silence(1.5), hum(50, 1.5)), SR);
    const returnMs = (0.5 + 2.5 + 1.5) * 1000;
    const secondRun = rows.filter((r) => r.frame.timestampMs > returnMs);
    const firstVoiced = secondRun.find((r) => r.frame.clarity > 0.9 && r.frame.frequencyHz > 0)!;
    const firstSuppressed = secondRun.find((r) => r.suppressedBy === 'hum')!;
    const delay = firstSuppressed.frame.timestampMs - firstVoiced.frame.timestampMs;
    expect(delay).toBeGreaterThanOrEqual(HUM_RECONFIRM_MS);
    expect(delay).toBeLessThan(HUM_RECONFIRM_MS + 150);
  });

  it('never mutes a wavering voice singing near a cached hum frequency', () => {
    let guard: MainsHumGuard | undefined;
    const rows = track(
      concat(
        silence(0.5),
        hum(50, 2.5),
        silence(1),
        // ≈ 100 Hz voice with gentle ±8¢ vibrato (≥ 5¢ spread), within the 100 Hz hum bucket.
        synthVoice({ sampleRate: SR, seconds: 4, baseHz: 100, vibratoCents: 8, vibratoHz: 5.5, leadMs: 0 }),
      ),
      SR,
      { setup: (p) => (guard = p.hum) },
    );
    expect(guard!.cachedBucketsHz).toContain(50);
    // Prime the 100 Hz bucket too, then sing: still nothing suppressed in the voice section.
    const voice = rows.filter((r) => r.frame.timestampMs > 4200);
    expect(voice.filter((r) => r.pitch.active).length).toBeGreaterThan(300);
    expect(voice.some((r) => r.suppressedBy === 'hum')).toBe(false);
  });

  it('caches buckets independently and keeps the 2¢ spread test for cached ones', () => {
    const g = new MainsHumGuard();
    let t = 0;
    for (; t <= 1600; t += 10) g.update(t, true, 100);
    expect(g.cachedBucketsHz).toEqual([100]);
    g.update(t, false, 0);
    // A voice wobbling ±5¢ around 100 Hz after caching: never suppressed.
    let suppressed = false;
    for (let k = 0; k < 300; k++, t += 10) {
      suppressed ||= g.update(t, true, 100 * 2 ** ((5 * Math.sin(k / 3)) / 1200));
    }
    expect(suppressed).toBe(false);
  });

  it('can be disabled for pure synthetic sweeps', () => {
    const rows = track(concat(silence(0.5), hum(50, 3)), SR, { setup: (p) => (p.hum.enabled = false) });
    expect(rows.some((r) => r.suppressedBy === 'hum')).toBe(false);
  });
});

describe('octave-folded drone-bleed guard', () => {
  const droneHz = 220;
  const tone = (hz: number, harmonics: number[]) =>
    synthVoice({ sampleRate: SR, seconds: 3, baseHz: hz, harmonics, amplitude: 0.1, leadMs: 300 });

  it('catches the drone fundamental bleeding into the mic', () => {
    const rows = track(tone(droneHz, [1, 0.5, 0.33, 0.25]), SR, { setup: (p) => p.setDrone(droneHz) });
    const first = rows.find((r) => r.suppressedBy === 'drone');
    expect(first).toBeDefined();
    expect(first!.frame.timestampMs - 300).toBeLessThan(1500);
    expect(rows.at(-1)!.droneBleedDetected).toBe(true);
  });

  it('catches a phone speaker radiating only the drone’s 2nd harmonic (+1 octave)', () => {
    const rows = track(tone(2 * droneHz, [1, 0.3]), SR, { setup: (p) => p.setDrone(droneHz) });
    const first = rows.find((r) => r.suppressedBy === 'drone');
    expect(first).toBeDefined();
    expect(first!.frame.timestampMs - 300).toBeLessThan(1500);
  });

  it('does not suppress a singer matching the drone with natural vibrato', () => {
    const rows = track(
      synthVoice({ sampleRate: SR, seconds: 3, baseHz: droneHz, vibratoCents: 20, vibratoHz: 5.5 }),
      SR,
      { setup: (p) => p.setDrone(droneHz) },
    );
    expect(rows.some((r) => r.suppressedBy === 'drone')).toBe(false);
    expect(rows.at(-1)!.droneBleedDetected).toBe(false);
  });
});

describe('frame-start playback lock in the pipeline', () => {
  it('drops frames overlapping reference playback and freezes the noise floor', () => {
    // 1 s quiet room, then a loud piano-like tail until 2 s, then the singer.
    const x = concat(
      silence(1),
      synthVoice({ sampleRate: SR, seconds: 1, baseHz: 330, amplitude: 0.3, leadMs: 0 }),
      synthVoice({ sampleRate: SR, seconds: 1.5, baseHz: 440, amplitude: 0.3, leadMs: 0 }),
    );
    const unlockSec = 2.05;
    let armed = false;
    const rows = track(x, SR, {
      setup: (p) => {
        const orig = p.process.bind(p);
        p.process = (f) => {
          if (!armed && f.timestampMs >= 1000) {
            p.setPlaybackLock(unlockSec);
            armed = true;
          }
          return orig(f);
        };
      },
    });
    const floorBefore = rows.find((r) => r.frame.timestampMs >= 1000)!.noiseFloorRms;
    const locked = rows.filter((r) => r.suppressedBy === 'lock');
    expect(locked.length).toBeGreaterThan(50);
    for (const r of locked) {
      expect(r.frame.timestampMs - r.frame.windowMs).toBeLessThan(unlockSec * 1000);
      expect(r.pitch.active).toBe(false);
      expect(r.noiseFloorRms).toBe(floorBefore);
    }
    const firstFree = rows.find((r) => r.frame.timestampMs - r.frame.windowMs >= unlockSec * 1000)!;
    expect(firstFree.suppressedBy).toBeNull();
    expect(rows.filter((r) => r.frame.timestampMs > 2600).every((r) => r.pitch.active)).toBe(true);
  });
});
