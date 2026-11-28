import { describe, expect, it } from 'vitest';
import { DEFAULT_MIN_FLOOR, NoiseFloorTracker, VoicingGate } from '../src/audio/noiseTracker';

const unvoiced = (rms: number) => ({ clarity: 0.3, rms, frequencyHz: 0 });
const voiced = (rms: number, frequencyHz = 220, clarity = 0.97) => ({ clarity, rms, frequencyHz });

describe('NoiseFloorTracker (count-based)', () => {
  it('averages only the last N = 250 unvoiced frames', () => {
    const t = new NoiseFloorTracker();
    for (let i = 0; i < 250; i++) t.update(unvoiced(0.1));
    for (let i = 0; i < 250; i++) t.update(unvoiced(0.002));
    expect(t.sampleCount).toBe(250);
    expect(t.noiseFloorRms).toBeCloseTo(0.002, 9);
  });

  it('a 10 s held note (≈940 voiced frames) never empties the estimate', () => {
    const t = new NoiseFloorTracker();
    for (let i = 0; i < 250; i++) t.update(unvoiced(0.004));
    for (let i = 0; i < 940; i++) t.update(voiced(0.2));
    expect(t.sampleCount).toBe(250);
    expect(t.noiseFloorRms).toBeCloseTo(0.004, 9);
  });

  it('freezes while the playback lock is active', () => {
    const t = new NoiseFloorTracker();
    for (let i = 0; i < 100; i++) t.update(unvoiced(0.003));
    for (let i = 0; i < 100; i++) t.update(unvoiced(0.3), true); // piano decay tail
    expect(t.noiseFloorRms).toBeCloseTo(0.003, 9);
  });

  it('gateOn = max(floor × 2.5, minFloor)', () => {
    const t = new NoiseFloorTracker();
    expect(t.gateOn).toBe(DEFAULT_MIN_FLOOR);
    for (let i = 0; i < 10; i++) t.update(unvoiced(0.01));
    expect(t.gateOn).toBeCloseTo(0.025, 9);
  });
});

describe('VoicingGate (range-checked Schmitt trigger)', () => {
  const gateOn = 0.01;

  it('enters at clarity ≥ 0.90 and rms ≥ gateOn, remains down to 0.80 / 0.7 × gateOn', () => {
    const g = new VoicingGate();
    expect(g.update(voiced(0.02, 220, 0.85), gateOn)).toBe(false);
    expect(g.update(voiced(0.02, 220, 0.92), gateOn)).toBe(true);
    expect(g.update(voiced(0.008, 220, 0.82), gateOn)).toBe(true);
    expect(g.update(voiced(0.006, 220, 0.82), gateOn)).toBe(false);
  });

  it('accepts the full E1–C7 singing range, including ±49¢ around the edge notes', () => {
    const g = new VoicingGate();
    for (const hz of [41.2, 41.2 * 2 ** (-49 / 1200), 65.4, 440, 1568, 2093, 2093 * 2 ** (49 / 1200)]) {
      g.reset();
      expect(g.update(voiced(0.05, hz), gateOn), `${hz} Hz`).toBe(true);
    }
  });

  it('drops out cleanly when pitch leaves E1–C7 in either state', () => {
    const g = new VoicingGate();
    expect(g.update(voiced(0.05, 39.5), gateOn)).toBe(false);
    expect(g.update(voiced(0.05, 440), gateOn)).toBe(true);
    expect(g.update(voiced(0.05, 2200), gateOn)).toBe(false);
    expect(g.update(voiced(0.05, 39.9), gateOn)).toBe(false);
  });
});
