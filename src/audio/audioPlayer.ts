/**
 * Module E: self-hosted piano playback (smplr, no CacheStorage — Workbox will
 * be the only cache owner) and a zero-asset additive drone synth.
 */
import { HttpStorage, Sampler } from 'smplr';
import { noteNameToMidi } from './pitchMath';

/** Vendored Salamander samples: one velocity layer, minor thirds, C3–C6. */
export const PIANO_SAMPLE_FILES = ['C3', 'Ds3', 'Fs3', 'A3', 'C4', 'Ds4', 'Fs4', 'A4', 'C5', 'Ds5', 'Fs5', 'A5', 'C6'] as const;
export const PIANO_LOW_MIDI = noteNameToMidi('C3');
export const PIANO_HIGH_MIDI = noteNameToMidi('C6');
/** Samples are trimmed to ~2.5 s; never sustain a note longer than this. */
export const MAX_NOTE_SECONDS = 2.3;
const RELEASE_SECONDS = 0.25;

export function pianoSampleUrl(file: string, base = import.meta.env.BASE_URL): string {
  return `${base}samples/piano/${file}.mp3`;
}

/** Shift a MIDI note by octaves into the sampled C3–C6 range. */
export function intoPianoRange(midi: number): number {
  let m = midi;
  while (m < PIANO_LOW_MIDI) m += 12;
  while (m > PIANO_HIGH_MIDI) m -= 12;
  return m;
}

export interface ScheduledPlayback {
  startSec: number;
  /** When the last note (including its release) has finished sounding. */
  endSec: number;
}

export class PianoPlayer {
  private readonly context: AudioContext;
  private readonly sampler: ReturnType<typeof Sampler>;
  readonly ready: Promise<void>;

  constructor(context: AudioContext) {
    this.context = context;
    const buffers: Record<string, string> = {};
    for (const file of PIANO_SAMPLE_FILES) buffers[file.replace('s', '#')] = pianoSampleUrl(file);
    this.sampler = Sampler(context, {
      buffers,
      storage: HttpStorage,
      decayTime: RELEASE_SECONDS,
      volume: 100,
      // smplr 1.2.1 copies these into its preset defaults even when undefined,
      // overriding its own defaults and producing a NaN detune. Pass them explicitly.
      detune: 0,
      lpfCutoffHz: 20000,
    });
    this.ready = this.sampler.load.then(() => undefined);
  }

  /** Retune every following note so A4 sounds at `a4Hz` (samples are A4 = 440 Hz). */
  setConcertPitch(a4Hz: number): void {
    this.sampler.setDetune(1200 * Math.log2(a4Hz / 440));
  }

  /** Play notes together (a chord or harmonic interval). */
  playTogether(midis: readonly number[], startSec: number, durationSec: number, velocity = 90): ScheduledPlayback {
    const d = Math.min(durationSec, MAX_NOTE_SECONDS);
    for (const note of midis) this.sampler.start({ note, time: startSec, duration: d, velocity });
    return { startSec, endSec: startSec + d + RELEASE_SECONDS };
  }

  /** Play notes one after another. */
  playSequence(midis: readonly number[], startSec: number, noteSec: number, gapSec = 0.05, velocity = 90): ScheduledPlayback {
    let t = startSec;
    let end = startSec;
    for (const note of midis) {
      end = this.playTogether([note], t, noteSec, velocity).endSec;
      t += noteSec + gapSec;
    }
    return { startSec, endSec: end };
  }

  /** Schedule slightly ahead of "now" so the first note is never clipped. */
  now(leadSec = 0.06): number {
    return this.context.currentTime + leadSec;
  }

  stopAll(): void {
    this.sampler.stop();
  }
}

/**
 * Continuous drone for "Using headphones" practice: fundamental + 2nd–4th
 * harmonics through a warm low-pass, 15 ms fades, infinite sustain.
 */
export class DroneSynth {
  private readonly context: AudioContext;
  private readonly out: GainNode;
  private readonly lpf: BiquadFilterNode;
  private readonly level: number;
  private oscs: OscillatorNode[] = [];
  private hz = 0;

  constructor(context: AudioContext, level = 0.18) {
    this.context = context;
    this.lpf = context.createBiquadFilter();
    this.lpf.type = 'lowpass';
    this.lpf.frequency.value = 1800;
    this.out = context.createGain();
    this.out.gain.value = 0;
    this.lpf.connect(this.out).connect(context.destination);
    this.level = level;
  }

  get frequencyHz(): number | null {
    return this.oscs.length ? this.hz : null;
  }

  start(frequencyHz: number): void {
    const t = this.context.currentTime;
    if (this.oscs.length) {
      this.setFrequency(frequencyHz);
      return;
    }
    this.hz = frequencyHz;
    const partials = [1, 0.5, 0.33, 0.25];
    this.oscs = partials.map((amp, i) => {
      const osc = this.context.createOscillator();
      osc.frequency.value = frequencyHz * (i + 1);
      const g = this.context.createGain();
      g.gain.value = amp / 2.08;
      osc.connect(g).connect(this.lpf);
      osc.start(t);
      return osc;
    });
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(0, t);
    this.out.gain.linearRampToValueAtTime(this.level, t + 0.015);
  }

  setFrequency(frequencyHz: number): void {
    this.hz = frequencyHz;
    const t = this.context.currentTime;
    this.oscs.forEach((osc, i) => osc.frequency.setTargetAtTime(frequencyHz * (i + 1), t, 0.01));
  }

  stop(): void {
    if (!this.oscs.length) return;
    const t = this.context.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(0, t + 0.015);
    for (const osc of this.oscs) osc.stop(t + 0.03);
    this.oscs = [];
  }

  dispose(): void {
    this.stop();
    this.lpf.disconnect();
    this.out.disconnect();
  }
}

