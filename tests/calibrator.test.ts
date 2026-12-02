import { describe, expect, it } from 'vitest';
import {
  fft,
  analyzeSilence,
  analyzeSpeech,
  analyzeSustain,
  dbfs,
  findings,
  lockCooldownSec,
  NARROWBAND_DB,
  type CalibrationReport,
} from '../src/audio/calibrator';

const SR = 48000;

function noise(seconds: number, rms: number, seed = 1, sr = SR): Float32Array {
  const x = new Float32Array(Math.round(sr * seconds));
  let s = seed >>> 0;
  const a = rms * Math.sqrt(3); // uniform → rms = a / √3
  for (let i = 0; i < x.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    x[i] = a * ((s / 2 ** 32) * 2 - 1);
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

function addInto(dst: Float32Array, src: Float32Array): Float32Array {
  for (let i = 0; i < dst.length; i++) dst[i] += src[i] ?? 0;
  return dst;
}

/** Harmonic vowel at `rms`, with an optional amplitude envelope (per-sample gain). */
function vowel(seconds: number, hz: number, rms: number, env?: (t: number) => number, sr = SR): Float32Array {
  const amps = [1, 0.6, 0.4, 0.25, 0.15];
  const norm = rms / Math.sqrt(amps.reduce((s, a) => s + (a * a) / 2, 0));
  const x = new Float32Array(Math.round(sr * seconds));
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    let v = 0;
    for (let k = 0; k < amps.length; k++) v += amps[k] * Math.sin(2 * Math.PI * hz * (k + 1) * t);
    x[i] = v * norm * (env ? env(t) : 1);
  }
  return x;
}

/**
 * Noise made of random-phase sinusoids between loHz and hiHz: exactly band-
 * limited, like audio that passed through a 16 kHz (or 8 kHz) call codec.
 */
function bandNoise(seconds: number, rms: number, loHz: number, hiHz: number, seed = 1, sr = SR): Float32Array {
  const x = new Float32Array(Math.round(sr * seconds));
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const count = 120;
  const amp = rms * Math.sqrt(2 / count);
  for (let c = 0; c < count; c++) {
    const f = loHz + rnd() * (hiHz - loHz);
    const ph = rnd() * 2 * Math.PI;
    const w = (2 * Math.PI * f) / sr;
    for (let i = 0; i < x.length; i++) x[i] += amp * Math.sin(w * i + ph);
  }
  return x;
}

/** Ideal low-pass via one big FFT: what a 16 kHz (or 8 kHz) call codec leaves after resampling. */
function brickwall(x: Float32Array, cutoffHz: number, sr = SR): Float32Array {
  let n = 1;
  while (n < x.length) n <<= 1;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(x);
  fft(re, im);
  const cut = Math.floor((cutoffHz / sr) * n);
  for (let k = cut + 1; k < n - cut; k++) re[k] = im[k] = 0;
  // Inverse FFT = conj(FFT(conj(X))) / n
  for (let k = 0; k < n; k++) im[k] = -im[k];
  fft(re, im);
  return Float32Array.from(x, (_, i) => re[i] / n);
}

/** "test, test, test": vowel + /s/ hiss + /t/ burst, all limited to `maxHz`. */
function sayTest(maxHz = 20000, sr = SR): Float32Array {
  const top = Math.min(maxHz, sr / 2 - 500);
  const word = (k: number) =>
    concat(
      vowel(0.18, 140, 0.05, undefined, sr),
      bandNoise(0.14, 0.03, Math.min(3000, top - 500), top, 9 + k, sr),
      noise(0.03, 1e-5, 2, sr),
      bandNoise(0.02, 0.04, 500, top, 4 + k, sr),
      noise(0.15, 1e-5, 5, sr),
    );
  return concat(word(0), word(1), word(2));
}

describe('silence', () => {
  it('measures the noise floor, ignoring a short click', () => {
    const x = noise(2, 1e-3);
    x.fill(0.5, 24000, 24100);
    const r = analyzeSilence(x, SR);
    expect(r.noiseDbfs).toBeCloseTo(-60, 0);
    expect(r.clipped).toBe(false);
  });
});

describe('speech bandwidth (Bluetooth call-mode check)', () => {
  it('a normal mic is wideband: sibilants reach above 9 kHz', () => {
    const r = analyzeSpeech(addInto(sayTest(), noise(3, 1e-4, 7)), SR, 1e-4);
    expect(r).toMatchObject({ bandwidth: 'wideband', reason: 'ok' });
    expect(r.speechMs).toBeGreaterThan(500);
    expect(r.highBandDb).toBeGreaterThan(NARROWBAND_DB + 20);
  });

  for (const cutoff of [7900, 3900]) {
    it(`a call-mode path limited to ${cutoff} Hz (16 / 8 kHz codec) is flagged`, () => {
      const room = addInto(bandNoise(3, 1e-4, 100, cutoff, 7), noise(3, 3e-5, 8));
      const r = analyzeSpeech(addInto(brickwall(sayTest(cutoff), cutoff), room), SR, 1e-4);
      expect(r).toMatchObject({ bandwidth: 'narrowband', reason: 'ok' });
      expect(r.highBandDb).toBeLessThan(NARROWBAND_DB - 8);
    });
  }

  it('cannot judge without enough speech or at low sample rates', () => {
    expect(analyzeSpeech(noise(3, 1e-4), SR, 1e-4)).toMatchObject({ bandwidth: 'unknown', reason: 'too-quiet' });
    expect(analyzeSpeech(sayTest(7900, 16000), 16000, 1e-4)).toMatchObject({ bandwidth: 'unknown', reason: 'low-sample-rate' });
  });
});

describe('sustained note', () => {
  /** 2.5 s note at −20 dBFS, then an exponential tail with the given RT60. */
  function sungNote(rt60: number, noiseRms: number, clipAt?: number): Float32Array {
    const note = vowel(2.5, 220, 0.1);
    const decay = vowel(1.5, 220, 0.1, (t) => 10 ** ((-60 * t) / rt60 / 20));
    const x = addInto(concat(noise(0.3, 0), note, decay), noise(4.3, noiseRms, 3));
    if (clipAt) for (let i = 0; i < x.length; i++) x[i] = Math.max(-clipAt, Math.min(clipAt, x[i] * 10));
    return x;
  }

  for (const rt60 of [0.3, 0.6, 1.2]) {
    it(`measures level, SNR and an echo tail of RT60 ${rt60} s`, () => {
      const r = analyzeSustain(sungNote(rt60, 1e-5), SR, 1e-5);
      expect(r.noteMs).toBeGreaterThan(2400);
      expect(r.voiceDbfs).toBeCloseTo(-20, 0);
      expect(r.snrDb).toBeCloseTo(80, 0);
      expect(r.clipped).toBe(false);
      expect(r.echoReason).toBe('ok');
      expect(r.echoSec!).toBeGreaterThan(rt60 * 0.85);
      expect(r.echoSec!).toBeLessThan(rt60 * 1.2 + 0.05);
    });
  }

  it('reports clipping, too-noisy rooms, missing tails and missing notes', () => {
    expect(analyzeSustain(sungNote(0.5, 1e-5, 0.97), SR, 1e-5).clipped).toBe(true);
    expect(analyzeSustain(sungNote(0.5, 3e-3), SR, 3e-3)).toMatchObject({ echoSec: null, echoReason: 'too-noisy' });
    const toTheEnd = addInto(vowel(3, 220, 0.1), noise(3, 1e-5));
    expect(analyzeSustain(toTheEnd, SR, 1e-5)).toMatchObject({ echoSec: null, echoReason: 'no-tail' });
    expect(analyzeSustain(noise(3, 1e-4), SR, 1e-4)).toMatchObject({ echoReason: 'no-note', noteMs: 0 });
  });

  it('bridges brief breaths inside the note', () => {
    const x = concat(vowel(1, 220, 0.1), noise(0.03, 1e-5), vowel(1, 220, 0.1), noise(0.5, 1e-5));
    expect(analyzeSustain(x, SR, 1e-5).noteMs).toBeGreaterThan(1950);
  });
});

describe('findings and tuning', () => {
  const report = (over: Partial<CalibrationReport['sustain']> = {}, bandwidth: 'wideband' | 'narrowband' = 'wideband'): CalibrationReport => ({
    silence: { noiseRms: 1e-4, noiseDbfs: -80, peak: 0.01, peakDbfs: -40, clipped: false },
    speech: { bandwidth, reason: 'ok', speechMs: 900, highBandDb: bandwidth === 'wideband' ? -20 : -80 },
    sustain: { noteMs: 2500, voiceRms: 0.1, voiceDbfs: -20, snrDb: 60, peak: 0.3, peakDbfs: -10, clipped: false, echoSec: 0.3, echoReason: 'ok', ...over },
  });

  it('grades a good setup as good everywhere', () => {
    expect(findings(report()).map((f) => f.grade)).toEqual(['good', 'good', 'good', 'good', 'good']);
  });

  it('flags Bluetooth call mode, clipping, low SNR and echo with advice', () => {
    const f = findings(report({ clipped: true, snrDb: 12, echoSec: 1.4 }, 'narrowband'));
    const by = Object.fromEntries(f.map((x) => [x.id, x]));
    expect(by.bandwidth.grade).toBe('poor');
    expect(by.bandwidth.advice).toMatch(/Bluetooth/);
    expect(by.level.advice).toMatch(/Clipping/);
    expect(by.snr.grade).toBe('poor');
    expect(by.echo.grade).toBe('poor');
  });

  it('echo tail lengthens the playback-lock cooldown within 50–500 ms', () => {
    expect(lockCooldownSec(null)).toBe(0.05);
    expect(lockCooldownSec(0.04)).toBe(0.05);
    expect(lockCooldownSec(0.6)).toBeCloseTo(0.3, 9);
    expect(lockCooldownSec(3)).toBe(0.5);
  });

  it('dBFS helper', () => {
    expect(dbfs(1)).toBe(0);
    expect(dbfs(0.1)).toBeCloseTo(-20, 9);
  });
});
