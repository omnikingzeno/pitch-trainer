/**
 * Optional room & mic diagnostic (Phase 2). Pure analysis of raw pre-filter
 * PCM recorded in three short steps:
 *
 *  1. silence        → noise floor
 *  2. "test, test"   → wideband check: a sibilant /s/ puts strong energy above
 *                      9 kHz; a Bluetooth headset in call (HFP) mode is band-
 *                      limited to 4 or 8 kHz, so that energy is missing
 *  3. sung "ah", then stop → voice level, SNR, clipping headroom and the
 *                      room's echo tail after the note ends
 *
 * Never blocks Mode 2; results are advice plus one tuning input (the echo tail
 * lengthens the half-duplex lock's cooldown after reference playback).
 */
import { CLIP_HARD_THRESHOLD, FLAT_TOP_DELTA, FLAT_TOP_LEVEL, FLAT_TOP_MIN_RUN } from './dspCore';

export const BLOCK_MS = 10;
/** Energy from here up to HIGH_BAND_TOP_HZ is "high band". */
export const HIGH_BAND_HZ = 9000;
export const HIGH_BAND_TOP_HZ = 16000;
/** Analysis needs content up to and above HIGH_BAND_HZ. */
export const MIN_WIDEBAND_SAMPLE_RATE = 22050;
/** Voice band the high band is compared with. */
export const VOICE_BAND_HZ: readonly [number, number] = [300, 4000];
/**
 * Pooled 9–16 kHz energy relative to the 0.3–4 kHz voice band, over all speech
 * frames. Below this → band-limited (call-mode) path.
 *
 * Calibrated on Vocadito: 22 of its 40 clips were recorded through a 16 kHz
 * path (a cliff of > 30 dB between 8 and 10 kHz) and score −78…−63 dB; the 18
 * full-range clips, including dull mics and ~11 kHz sources, score −42…−13 dB.
 * The threshold sits in the middle of that 21 dB gap.
 *
 * A one-shot FFT (Hann, 2048 points) rather than the plan's 4th-order 9 kHz
 * HPF: the HPF is only ~6 dB down at 7.8 kHz, so energy just under an 8 kHz
 * cutoff leaked through and a call-mode headset could look full-range.
 */
export const NARROWBAND_DB = -52;
export const FFT_SIZE = 2048;
/** At least this much speech (ms) is needed to judge the bandwidth. */
export const MIN_SPEECH_MS = 200;
const SNR_NOISE_FLOOR = 1e-5;

export const dbfs = (rms: number): number => 20 * Math.log10(Math.max(rms, 1e-9));

export function blockRms(pcm: Float32Array, sampleRate: number, blockMs = BLOCK_MS): Float64Array {
  const n = Math.max(1, Math.round((sampleRate * blockMs) / 1000));
  const out = new Float64Array(Math.floor(pcm.length / n));
  for (let b = 0; b < out.length; b++) {
    let e = 0;
    for (let i = b * n; i < (b + 1) * n; i++) e += pcm[i] * pcm[i];
    out[b] = Math.sqrt(e / n);
  }
  return out;
}

export function quantile(values: ArrayLike<number>, q: number): number {
  if (values.length === 0) return NaN;
  const s = Float64Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

export interface ClipStats {
  peak: number;
  peakDbfs: number;
  clipped: boolean;
}

/** Same rules as the live detector: hard clip or a limiter flat-top run. */
export function clipStats(pcm: Float32Array): ClipStats {
  let peak = 0;
  let run = 0;
  let flat = false;
  for (let i = 0; i < pcm.length; i++) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
    const d = i > 0 ? pcm[i] - pcm[i - 1] : 1;
    if (a > FLAT_TOP_LEVEL && Math.abs(d) < FLAT_TOP_DELTA) {
      if (++run >= FLAT_TOP_MIN_RUN) flat = true;
    } else run = 0;
  }
  return { peak, peakDbfs: dbfs(peak), clipped: peak >= CLIP_HARD_THRESHOLD || flat };
}

// ---------------------------------------------------------------------------
// Step 1: silence
// ---------------------------------------------------------------------------

export interface SilenceResult extends ClipStats {
  noiseRms: number;
  noiseDbfs: number;
}

export function analyzeSilence(pcm: Float32Array, sampleRate: number): SilenceResult {
  // Lower quartile of the blocks: a cough or a click does not raise the floor.
  const noiseRms = quantile(blockRms(pcm, sampleRate), 0.25);
  return { ...clipStats(pcm), noiseRms, noiseDbfs: dbfs(noiseRms) };
}

// ---------------------------------------------------------------------------
// Step 2: speech bandwidth (Bluetooth HFP check)
// ---------------------------------------------------------------------------

export type Bandwidth = 'wideband' | 'narrowband' | 'unknown';

export interface SpeechResult {
  bandwidth: Bandwidth;
  /** Why the verdict is 'unknown'. */
  reason: 'ok' | 'too-quiet' | 'low-sample-rate';
  speechMs: number;
  /** Pooled high-band energy relative to the voice band (dB); NaN when unknown. */
  highBandDb: number;
}

export function speechThreshold(noiseRms: number): number {
  return Math.max(4 * noiseRms, 3e-4);
}

/** In-place iterative radix-2 complex FFT (size must be a power of two). */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** Hann-windowed FFT band energies of one FFT_SIZE frame. */
class FrameSpectra {
  private readonly hann = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  private readonly re = new Float64Array(FFT_SIZE);
  private readonly im = new Float64Array(FFT_SIZE);
  private readonly voiceFrom: number;
  private readonly voiceTo: number;
  private readonly hiFrom: number;
  private readonly hiTo: number;

  constructor(sampleRate: number) {
    const binHz = sampleRate / FFT_SIZE;
    const top = Math.min(FFT_SIZE / 2 - 1, Math.floor((0.95 * sampleRate) / 2 / binHz));
    this.voiceFrom = Math.ceil(VOICE_BAND_HZ[0] / binHz);
    this.voiceTo = Math.floor(VOICE_BAND_HZ[1] / binHz);
    this.hiFrom = Math.ceil(HIGH_BAND_HZ / binHz);
    this.hiTo = Math.min(top, Math.floor(HIGH_BAND_TOP_HZ / binHz));
  }

  /** Energy in the voice band and in the high band. */
  bands(frame: Float32Array): { voice: number; high: number } {
    for (let i = 0; i < FFT_SIZE; i++) {
      this.re[i] = frame[i] * this.hann[i];
      this.im[i] = 0;
    }
    fft(this.re, this.im);
    const power = (k: number) => this.re[k] * this.re[k] + this.im[k] * this.im[k];
    let voice = 0;
    let high = 0;
    for (let k = this.voiceFrom; k <= this.voiceTo; k++) voice += power(k);
    for (let k = this.hiFrom; k <= this.hiTo; k++) high += power(k);
    return { voice, high };
  }
}

export function analyzeSpeech(pcm: Float32Array, sampleRate: number, noiseRms: number): SpeechResult {
  const n = Math.round((sampleRate * BLOCK_MS) / 1000);
  const levels = blockRms(pcm, sampleRate);
  const threshold = speechThreshold(noiseRms);
  let speechBlocks = 0;
  for (const l of levels) if (l >= threshold) speechBlocks++;
  const speechMs = speechBlocks * BLOCK_MS;
  if (sampleRate < MIN_WIDEBAND_SAMPLE_RATE) return { bandwidth: 'unknown', reason: 'low-sample-rate', speechMs, highBandDb: NaN };
  if (speechMs < MIN_SPEECH_MS) return { bandwidth: 'unknown', reason: 'too-quiet', speechMs, highBandDb: NaN };

  const spectra = new FrameSpectra(sampleRate);
  let voice = 0;
  let high = 0;
  let frames = 0;
  // Half-overlapping frames whose centre block is speech; energies pooled.
  for (let start = 0; start + FFT_SIZE <= pcm.length; start += FFT_SIZE / 2) {
    const centreBlock = Math.floor((start + FFT_SIZE / 2) / n);
    if (centreBlock >= levels.length || levels[centreBlock] < threshold) continue;
    const b = spectra.bands(pcm.subarray(start, start + FFT_SIZE));
    voice += b.voice;
    high += b.high;
    frames++;
  }
  if (frames < 3 || voice <= 0) return { bandwidth: 'unknown', reason: 'too-quiet', speechMs, highBandDb: NaN };
  const highBandDb = 10 * Math.log10(Math.max(high / voice, 1e-15));
  return { bandwidth: highBandDb < NARROWBAND_DB ? 'narrowband' : 'wideband', reason: 'ok', speechMs, highBandDb };
}

// ---------------------------------------------------------------------------
// Step 3: sustained note → level, SNR, headroom, echo tail
// ---------------------------------------------------------------------------

export interface SustainResult extends ClipStats {
  /** Longest sung run found (ms); 0 if none. */
  noteMs: number;
  voiceRms: number;
  voiceDbfs: number;
  snrDb: number;
  /** Estimated RT60 (s) from the −5 → −25 dB decay after the note; null if not measurable. */
  echoSec: number | null;
  echoReason: 'ok' | 'no-note' | 'no-tail' | 'too-noisy';
}

const MIN_NOTE_MS = 500;
const RUN_GAP_BLOCKS = 5;

export function analyzeSustain(pcm: Float32Array, sampleRate: number, noiseRms: number): SustainResult {
  const levels = blockRms(pcm, sampleRate);
  const clip = clipStats(pcm);
  const threshold = Math.max(6 * noiseRms, 3e-4);

  // Longest run of loud blocks, bridging gaps up to 50 ms.
  let best = { start: -1, end: -2 };
  let start = -1;
  let lastLoud = -1;
  for (let b = 0; b <= levels.length; b++) {
    const loud = b < levels.length && levels[b] >= threshold;
    if (loud) {
      if (start < 0 || b - lastLoud > RUN_GAP_BLOCKS) start = b;
      lastLoud = b;
      if (lastLoud - start > best.end - best.start) best = { start, end: lastLoud };
    }
  }
  const noteMs = best.start < 0 ? 0 : (best.end - best.start + 1) * BLOCK_MS;
  const empty = { ...clip, noteMs, voiceRms: 0, voiceDbfs: -Infinity, snrDb: -Infinity, echoSec: null };
  if (noteMs < MIN_NOTE_MS) return { ...empty, echoReason: 'no-note' };

  const run = levels.subarray(best.start, best.end + 1);
  const voiceRms = quantile(run, 0.5);
  const snrDb = dbfs(voiceRms) - dbfs(Math.max(noiseRms, SNR_NOISE_FLOOR));
  const base = { ...clip, noteMs, voiceRms, voiceDbfs: dbfs(voiceRms), snrDb };

  // Echo tail: from the last block within 3 dB of the note level, time to fall
  // from −5 to −25 dB. Needs ≥ 35 dB SNR so −25 dB is clear of the noise.
  const L0 = dbfs(voiceRms);
  if (L0 - dbfs(Math.max(noiseRms, SNR_NOISE_FLOOR)) < 35) return { ...base, echoSec: null, echoReason: 'too-noisy' };
  let endBlock = best.end;
  while (endBlock > best.start && dbfs(levels[endBlock]) < L0 - 3) endBlock--;
  let t5 = -1;
  let t25 = -1;
  for (let b = endBlock; b < levels.length; b++) {
    const l = dbfs(levels[b]);
    if (t5 < 0 && l <= L0 - 5) t5 = b;
    if (l <= L0 - 25) {
      t25 = b;
      break;
    }
  }
  if (t5 < 0 || t25 < 0) return { ...base, echoSec: null, echoReason: 'no-tail' };
  return { ...base, echoSec: (3 * (t25 - t5) * BLOCK_MS) / 1000, echoReason: 'ok' };
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

export type Grade = 'good' | 'ok' | 'poor';

export interface Finding {
  id: 'noise' | 'bandwidth' | 'snr' | 'level' | 'echo';
  label: string;
  value: string;
  grade: Grade | 'unknown';
  advice: string;
}

export interface CalibrationReport {
  silence: SilenceResult;
  speech: SpeechResult;
  sustain: SustainResult;
}

const f1 = (x: number) => x.toFixed(1);

export function findings(r: CalibrationReport): Finding[] {
  const out: Finding[] = [];
  const n = r.silence.noiseDbfs;
  out.push({
    id: 'noise',
    label: 'Background noise',
    value: `${f1(n)} dBFS`,
    grade: n < -60 ? 'good' : n < -45 ? 'ok' : 'poor',
    advice:
      n < -60 ? 'Quiet room.' : n < -45 ? 'Some background noise. It is filtered out, but a quieter spot helps soft singing.' : 'Noisy. Fans, traffic or music may hide quiet notes; try a quieter spot.',
  });

  const sp = r.speech;
  out.push({
    id: 'bandwidth',
    label: 'Microphone bandwidth',
    value: sp.bandwidth === 'unknown' ? '—' : sp.bandwidth === 'wideband' ? 'Full range' : 'Limited (≤ 8 kHz)',
    grade: sp.bandwidth === 'unknown' ? 'unknown' : sp.bandwidth === 'wideband' ? 'good' : 'poor',
    advice:
      sp.reason === 'too-quiet'
        ? 'Could not hear enough speech to check. Run the check again and say “test” clearly.'
        : sp.reason === 'low-sample-rate'
          ? 'The audio runs at a low sample rate, so this cannot be checked.'
          : sp.bandwidth === 'wideband'
            ? 'Your mic passes the full voice range.'
            : 'This sounds like a Bluetooth headset in call mode. Its mic is band-limited and processed; use the built-in or a wired mic for singing, and keep the headphones for listening.',
  });

  const s = r.sustain;
  if (s.echoReason === 'no-note') {
    out.push({
      id: 'snr',
      label: 'Voice vs noise',
      value: '—',
      grade: 'unknown',
      advice: 'Did not hear a sustained note. Run the check again and sing a steady “ah” until the bar says stop.',
    });
    return out;
  }
  out.push({
    id: 'snr',
    label: 'Voice vs noise',
    value: `${f1(s.snrDb)} dB`,
    grade: s.snrDb >= 30 ? 'good' : s.snrDb >= 18 ? 'ok' : 'poor',
    advice:
      s.snrDb >= 30 ? 'Your voice stands well clear of the background.' : s.snrDb >= 18 ? 'Usable. Moving a little closer to the mic will make soft notes steadier.' : 'Your voice is close to the noise level. Move closer to the mic or find a quieter spot.',
  });
  out.push({
    id: 'level',
    label: 'Input level',
    value: `voice ${f1(s.voiceDbfs)} dBFS, peak ${f1(s.peakDbfs)} dBFS`,
    grade: s.clipped ? 'poor' : s.peakDbfs > -1 ? 'ok' : 'good',
    advice: s.clipped
      ? 'Clipping: the mic is overloaded. Move back a little or lower the input volume in your system settings.'
      : s.peakDbfs > -1
        ? 'Close to the limit. Move back slightly for your loudest notes.'
        : s.voiceDbfs < -55
          ? 'Very quiet, but still detected. Raising the system input volume gives more margin.'
          : 'Good level with headroom.',
  });
  out.push({
    id: 'echo',
    label: 'Room echo',
    value: s.echoSec === null ? '—' : `${f1(s.echoSec)} s`,
    grade: s.echoSec === null ? 'unknown' : s.echoSec < 0.4 ? 'good' : s.echoSec < 0.9 ? 'ok' : 'poor',
    advice:
      s.echoReason === 'too-noisy'
        ? 'The room is too noisy to measure the echo.'
        : s.echoReason === 'no-tail'
          ? 'Stop singing when the bar says stop so the echo can be measured.'
          : s.echoSec! < 0.4
            ? 'Dry room. Ideal.'
            : s.echoSec! < 0.9
              ? 'Some echo. The app waits a little longer after the reference note before listening.'
              : 'Very echoey. Soft furnishings or a smaller room will make note endings cleaner.',
  });
  return out;
}

/** Extra quiet time after reference playback before listening again. */
export function lockCooldownSec(echoSec: number | null | undefined): number {
  if (echoSec === null || echoSec === undefined || !Number.isFinite(echoSec)) return 0.05;
  return Math.min(0.5, Math.max(0.05, echoSec / 2));
}
