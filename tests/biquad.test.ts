import { describe, expect, it } from 'vitest';
import { Biquad, ButterworthHighpass4 } from '../src/audio/biquad';

const db = (g: number) => 20 * Math.log10(g);

describe('Butterworth biquads', () => {
  it('2nd-order HPF @ 35 Hz is −3 dB at cutoff, preserves C2 and keeps E1 within 2 dB', () => {
    for (const sr of [44100, 48000]) {
      const hpf = Biquad.highpass(sr, 35);
      expect(db(hpf.magnitudeAt(sr, 35))).toBeCloseTo(-3.01, 1);
      expect(db(hpf.magnitudeAt(sr, 65.41))).toBeGreaterThan(-0.5);
      expect(db(hpf.magnitudeAt(sr, 41.2))).toBeGreaterThan(-2);
      expect(db(hpf.magnitudeAt(sr, 10))).toBeLessThan(-20);
    }
  });

  it('2nd-order LPF @ 3 kHz is −3 dB at cutoff, keeps C7 within 1 dB, cuts sibilance', () => {
    const lpf = Biquad.lowpass(48000, 3000);
    expect(db(lpf.magnitudeAt(48000, 3000))).toBeCloseTo(-3.01, 1);
    expect(db(lpf.magnitudeAt(48000, 2093))).toBeGreaterThan(-1);
    expect(db(lpf.magnitudeAt(48000, 8000))).toBeLessThan(-15);
  });

  it('1.5 Hz control-rate LPF attenuates 6 Hz vibrato to ≈ 6.2 %', () => {
    for (const hop of [512, 1024]) {
      const fs = 48000 / hop;
      const lpf = Biquad.lowpass(fs, 1.5);
      const g = lpf.magnitudeAt(fs, 6);
      expect(g).toBeGreaterThan(0.05);
      expect(g).toBeLessThan(0.075);
    }
  });

  it('4th-order HPF section Qs give a maximally flat −3 dB @ cutoff and −24 dB/oct', () => {
    const hp = new ButterworthHighpass4(48000, 9000);
    expect(db(hp.magnitudeAt(48000, 9000))).toBeCloseTo(-3.01, 0);
    expect(db(hp.magnitudeAt(48000, 1000))).toBeLessThan(-70);
    expect(db(hp.magnitudeAt(48000, 15000))).toBeGreaterThan(-0.5);
  });

  it('seedSteadyState yields a transient-free output for a constant input', () => {
    const lpf = Biquad.lowpass(93.75, 1.5);
    lpf.seedSteadyState(-123.4);
    for (let i = 0; i < 50; i++) expect(lpf.process(-123.4)).toBeCloseTo(-123.4, 9);
  });

  it('recomputing coefficients preserves state (hop-switch reconfiguration)', () => {
    const lpf = Biquad.lowpass(93.75, 1.5);
    lpf.seedSteadyState(50);
    lpf.setLowpass(46.875, 1.5);
    lpf.seedSteadyState(50);
    for (let i = 0; i < 20; i++) expect(lpf.process(50)).toBeCloseTo(50, 9);
  });

  it('rejects invalid cutoffs', () => {
    expect(() => Biquad.lowpass(48000, 30000)).toThrow(RangeError);
    expect(() => Biquad.highpass(48000, 0)).toThrow(RangeError);
  });
});
