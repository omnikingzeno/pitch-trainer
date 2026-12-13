import { describe, expect, it } from 'vitest';
import { DspCore } from '../src/audio/dspCore';
import { VOICE_RANGE_HIGH_MIDI, VOICE_RANGE_LOW_MIDI, midiToHz, midiToNoteName, noteNameToMidi } from '../src/audio/pitchMath';
import {
  centsError,
  dbToGain,
  harmonicTone,
  normalize,
  runCore,
  sawtooth,
  settledFrames,
  sine,
} from './helpers/signals';

const SAMPLE_RATES = [44100, 48000] as const;
/**
 * Each sweep runs all 69 notes E1–C7 through the DSP core: 3–4 s on a fast
 * desktop, more on a shared CI runner, so Vitest's 5 s default is too tight.
 */
const SWEEP_TIMEOUT_MS = 60_000;
const HOPS = [512, 1024] as const;

function maxAbsCentsError(frames: { frequencyHz: number }[], refHz: number): number {
  let worst = 0;
  for (const f of frames) worst = Math.max(worst, Math.abs(centsError(f.frequencyHz, refHz)));
  return worst;
}

describe('clean pitch sweep across the full singing range E1–C7 (±2 cents)', () => {
  const lo = VOICE_RANGE_LOW_MIDI;
  const hi = VOICE_RANGE_HIGH_MIDI;
  for (const sampleRate of SAMPLE_RATES) {
    for (const hopSize of HOPS) {
      for (const [label, gen] of [
        ['sine', sine],
        ['sawtooth', sawtooth],
      ] as const) {
        it(`${label} @ ${sampleRate} Hz, hop ${hopSize}`, () => {
          for (let midi = lo; midi <= hi; midi++) {
            const hz = midiToHz(midi);
            const frames = settledFrames(runCore(gen(sampleRate, hz, 0.45), sampleRate, { hopSize }));
            expect(frames.length, midiToNoteName(midi)).toBeGreaterThan(5);
            for (const f of frames) expect(f.clarity, midiToNoteName(midi)).toBeGreaterThan(0.9);
            expect(maxAbsCentsError(frames, hz), midiToNoteName(midi)).toBeLessThanOrEqual(2);
          }
        }, SWEEP_TIMEOUT_MS);
      }
    }
  }
});

describe('smartphone bass roll-off & missing fundamental', () => {
  for (const sampleRate of SAMPLE_RATES) {
    for (const note of ['C2', 'E2']) {
      for (const db of [-15, -20]) {
        it(`${note} with fundamental ${db} dB @ ${sampleRate} Hz locks to the true fundamental`, () => {
          const hz = midiToHz(noteNameToMidi(note));
          const amps = [dbToGain(db), 1, 0.8, 0.6, 0.45, 0.3];
          const tone = normalize(harmonicTone(sampleRate, hz, 0.6, amps), 0.5);
          const frames = settledFrames(runCore(tone, sampleRate));
          expect(maxAbsCentsError(frames, hz)).toBeLessThanOrEqual(2);
        });
      }
    }

    it(`missing-fundamental E2 (harmonics 2–6 only) @ ${sampleRate} Hz does not jump to E3`, () => {
      const hz = midiToHz(noteNameToMidi('E2'));
      const tone = normalize(harmonicTone(sampleRate, hz, 0.6, [0, 1, 0.8, 0.6, 0.45, 0.3]), 0.5);
      const frames = settledFrames(runCore(tone, sampleRate));
      expect(maxAbsCentsError(frames, hz)).toBeLessThanOrEqual(2);
    });
  }
});

describe('range edges & bogus sub-audio estimates', () => {
  for (const sampleRate of SAMPLE_RATES) {
    for (const note of ['E1', 'C7']) {
      it(`voice-like ${note} @ ${sampleRate} Hz tracks within ±2 cents (no octave error)`, () => {
        const hz = midiToHz(noteNameToMidi(note));
        const tone = normalize(harmonicTone(sampleRate, hz, 0.6, [1, 0.6, 0.4, 0.25, 0.15]), 0.3);
        const frames = settledFrames(runCore(tone, sampleRate), 150);
        expect(frames.every((f) => f.clarity > 0.9)).toBe(true);
        expect(maxAbsCentsError(frames, hz)).toBeLessThanOrEqual(2);
      });
    }

    it(`room noise @ ${sampleRate} Hz never yields estimates below 30 Hz`, () => {
      // Pink-ish noise (one-pole low-passed white noise), like a quiet room.
      const x = new Float32Array(sampleRate * 2);
      let seed = 12345;
      let y = 0;
      for (let i = 0; i < x.length; i++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        y = 0.995 * y + 0.005 * (seed / 2 ** 32 - 0.5);
        x[i] = y * 4;
      }
      const frames = runCore(x, sampleRate);
      expect(frames.length).toBeGreaterThan(50);
      for (const f of frames) expect(f.frequencyHz === 0 || f.frequencyHz >= 29.9, String(f.frequencyHz)).toBe(true);
    });
  }
});

describe('pre-filter clipping & flat-top detection', () => {
  const sr = 48000;

  it('flags hard clipping (±1.0)', () => {
    const x = sine(sr, 220, 0.3, 1.5).map((v) => Math.max(-1, Math.min(1, v)));
    const frames = runCore(x, sr);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((f) => f.isClipping)).toBe(true);
  });

  it('flags OS-limiter flat-tops at ±0.88 (below the hard-clip threshold)', () => {
    const x = sine(sr, 220, 0.3, 1.2).map((v) => Math.max(-0.88, Math.min(0.88, v)));
    const frames = runCore(x, sr);
    expect(frames.every((f) => f.rawPeak < 0.95)).toBe(true);
    expect(frames.every((f) => f.isClipping)).toBe(true);
  });

  it('does not flag a clean, loud 0.75-amplitude C2 sine', () => {
    const frames = runCore(sine(sr, midiToHz(noteNameToMidi('C2')), 0.5, 0.75), sr);
    expect(frames.some((f) => f.isClipping)).toBe(false);
  });

  it('does not flag a clean 0.9-amplitude C2 sine (slow peaks are not flat-tops)', () => {
    const frames = runCore(sine(sr, midiToHz(noteNameToMidi('C2')), 0.5, 0.9), sr);
    expect(frames.some((f) => f.isClipping)).toBe(false);
  });

  it('flags a short 6-sample flat run inside an otherwise clean signal', () => {
    const x = sine(sr, 220, 0.3, 0.5);
    const at = 9000;
    for (let i = 0; i < 7; i++) x[at + i] = 0.9;
    const frames = runCore(x, sr);
    const hit = frames.filter((f) => f.isClipping);
    expect(hit.length).toBe(1);
    const endFrame = (hit[0].timestampMs / 1000) * sr;
    expect(endFrame).toBeGreaterThan(at);
    expect(endFrame - 512).toBeLessThanOrEqual(at + 7);
  });
});

describe('deterministic audio-clock framing', () => {
  it('emits the first frame once the 4096-sample window is full, then every hop', () => {
    const sr = 48000;
    const startFrame = 96000; // context has been running for 2 s
    const frames = runCore(sine(sr, 440, 0.5), sr, { startFrame });
    const ends = frames.map((f) => Math.round((f.timestampMs / 1000) * sr));
    expect(ends[0]).toBe(startFrame + 4096);
    for (let i = 1; i < ends.length; i++) expect(ends[i] - ends[i - 1]).toBe(512);
    expect(frames[0].windowMs).toBeCloseTo((4096 / sr) * 1000, 9);
  });

  it('switches hop size 512 → 1024 mid-note without a pitch transient', () => {
    const sr = 48000;
    const frames = runCore(sine(sr, 440, 1.0), sr, { switchHopAtFrame: { frame: 24000, hopSize: 1024 } });
    const ends = frames.map((f) => Math.round((f.timestampMs / 1000) * sr));
    const before = frames.filter((f) => f.hopSize === 512);
    const after = frames.filter((f) => f.hopSize === 1024);
    expect(before.length).toBeGreaterThan(10);
    expect(after.length).toBeGreaterThan(10);
    const firstAfter = frames.indexOf(after[1]);
    expect(ends[firstAfter] - ends[firstAfter - 1]).toBe(1024);
    expect(maxAbsCentsError(settledFrames(frames), 440)).toBeLessThanOrEqual(2);
  });

  it('reports silence as frequency 0 / clarity 0', () => {
    const frames = runCore(new Float32Array(48000 * 0.3), 48000);
    expect(frames.every((f) => f.frequencyHz === 0 && f.clarity === 0 && f.rms === 0)).toBe(true);
  });

  it('rejects sub-40 Hz handling thumps from the post-filter RMS', () => {
    const sr = 48000;
    const thump = sine(sr, 12, 1.0, 0.5);
    const voice = sine(sr, 220, 1.0, 0.5);
    const thumpRms = settledFrames(runCore(thump, sr), 500).at(-1)!.rms;
    const voiceRms = settledFrames(runCore(voice, sr), 500).at(-1)!.rms;
    // 35 Hz 2nd-order HPF: a 12 Hz thump is ≈ −18.6 dB down.
    expect(thumpRms).toBeLessThan(voiceRms * 0.15);
  });
});

describe('wideband diagnostic tap (pre-LPF high-band ratio)', () => {
  const sr = 48000;

  it('is null when disabled or below 22.05 kHz', () => {
    expect(runCore(sine(sr, 440, 0.2), sr)[0].highBandRatio).toBeNull();
    const low = new DspCore({ sampleRate: 16000 });
    low.setDiagnosticTap(true);
    expect(low.diagnosticTapActive).toBe(false);
  });

  it('separates sibilant high-band energy from loud vowel energy', () => {
    const vowel = harmonicTone(sr, 220, 0.4, [0.5, 0.4, 0.3, 0.2]);
    const hiss = new Float32Array(vowel.length);
    let seed = 1;
    for (let i = 0; i < hiss.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      // Vowel + /s/-like energy: a 10 kHz partial plus broadband noise.
      hiss[i] = vowel[i] + 0.05 * Math.sin((2 * Math.PI * 10000 * i) / sr) + 0.02 * (seed / 2 ** 32 - 0.5);
    }
    const vowelRatio = settledFrames(runCore(vowel, sr, { diagnosticTap: true })).at(-1)!.highBandRatio!;
    const hissRatio = settledFrames(runCore(hiss, sr, { diagnosticTap: true })).at(-1)!.highBandRatio!;
    expect(vowelRatio).toBeLessThan(1e-4);
    expect(hissRatio).toBeGreaterThan(vowelRatio * 100);
  });
});
