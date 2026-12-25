/**
 * Real-voice regression suite: the full DspCore → PitchPipeline path on the 40
 * Vocadito solo-singing clips (CC BY 4.0), scored frame by frame against the
 * hand-corrected f0 annotations.
 *
 * Needs the dataset: `npm run fetch:vocadito` (58.5 MB, git-ignored). Without
 * it the suite is skipped locally; CI fetches it.
 *
 * Two outputs are scored:
 *  - detector: raw MPM estimates on frames the voicing gate passes, stamped at
 *    the analysis-window centre (timestampMs − windowMs / 2);
 *  - needle: the user-facing median-smoothed pitch, which lags the detector by
 *    half the display-median span.
 *
 * Thresholds sit just below the values measured when the suite was added, so a
 * change that makes real-voice tracking worse fails here. If a change makes
 * things better, tighten them.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { absCentsToHz, hzToMidi } from '../src/audio/pitchMath';
import { DISPLAY_MEDIAN_MS } from '../src/audio/pitchTracker';
import { groupNotes, pitchCurve, songRange, timePerNote } from '../src/audio/songRange';
import { RangeFinder } from '../src/audio/vocalRange';
import {
  accumulate,
  emptyCounts,
  mergeCounts,
  metrics,
  parseF0Csv,
  type F0Contour,
  type F0Counts,
  type F0Metrics,
  type PredictedFrame,
} from './helpers/f0Eval';
import { track } from './helpers/voice';
import { readWav } from './helpers/wav';
import { NARROWBAND_DB, analyzeSpeech, blockRms, quantile } from '../src/audio/calibrator';

const DIR = join(__dirname, 'fixtures', 'vocadito');
const AVAILABLE = existsSync(join(DIR, '.complete'));
const TRACKS = 40;
const NEEDLE_LAG_MS = DISPLAY_MEDIAN_MS / 2;

/** Aggregate (all frames of all clips pooled) floors and ceilings. */
const DETECTOR = {
  maxMace: 7.0,
  minRpa10: 0.63,
  minRpa20: 0.83,
  minRpa50: 0.955,
  maxOctaveErrorRate: 0.01,
  minVoicingRecall: 0.88,
  maxVoicingFalseAlarm: 0.09,
};
const NEEDLE = {
  maxMace: 7.5,
  minRpa50: 0.915,
  maxOctaveErrorRate: 0.008,
  minVoicingRecall: 0.95,
};
/** Every individual clip must clear these. */
const PER_CLIP = {
  minVoicingRecall: 0.65,
  minRpa50: 0.85,
  maxOctaveErrorRate: 0.08,
};

interface ClipResult {
  id: number;
  seconds: number;
  ref: F0Contour;
  detector: PredictedFrame[];
  needle: PredictedFrame[];
  detectorCounts: F0Counts;
  needleCounts: F0Counts;
  /** Notes the vocal range finder would count. */
  heldNotes: number[];
  /** Lowest and highest melody note, as Sing Along would report them. */
  melody: { low: number; high: number };
}

const clips: ClipResult[] = [];

function fmt(m: F0Metrics): string {
  return (
    `MACE ${m.mace.toFixed(2)}¢  RPA10 ${(m.rpa10 * 100).toFixed(1)}%  RPA20 ${(m.rpa20 * 100).toFixed(1)}%  ` +
    `RPA50 ${(m.rpa50 * 100).toFixed(2)}%  octave ${(m.octaveErrorRate * 100).toFixed(2)}%  ` +
    `recall ${(m.voicingRecall * 100).toFixed(1)}%  false-alarm ${(m.voicingFalseAlarm * 100).toFixed(1)}%  (${m.coVoiced} frames)`
  );
}

describe.skipIf(!AVAILABLE)('real-voice regression (Vocadito, 40 clips)', () => {
  beforeAll(() => {
    for (let id = 1; id <= TRACKS; id++) {
      const { sampleRate, samples } = readWav(join(DIR, 'Audio', `vocadito_${id}.wav`));
      const ref = parseF0Csv(readFileSync(join(DIR, 'Annotations', 'F0', `vocadito_${id}_f0.csv`), 'utf8'));
      const rows = track(samples, sampleRate);
      const finder = new RangeFinder();
      for (const r of rows) finder.update(r.pitch);
      const centre = (r: (typeof rows)[number]) => r.frame.timestampMs - r.frame.windowMs / 2;
      const detector = rows.map((r) => ({
        tMs: centre(r),
        hz: r.gateVoiced && r.suppressedBy === null ? r.frame.frequencyHz : null,
      }));
      const needle = rows.map((r) => ({
        tMs: centre(r),
        hz: r.pitch.displayAbsCents === null ? null : absCentsToHz(r.pitch.displayAbsCents),
      }));
      clips.push({
        id,
        seconds: samples.length / sampleRate,
        ref,
        detector,
        needle,
        detectorCounts: accumulate(emptyCounts(), ref, detector),
        needleCounts: accumulate(emptyCounts(), ref, needle, -NEEDLE_LAG_MS),
        heldNotes: [...finder.notes],
        melody: songRange(groupNotes(pitchCurve(rows.map((r) => r.frame), sampleRate)).notes)!,
      });
    }
    const det = metrics(mergeCounts(clips.map((c) => c.detectorCounts)));
    const ndl = metrics(mergeCounts(clips.map((c) => c.needleCounts)));
    const minutes = clips.reduce((s, c) => s + c.seconds, 0) / 60;
    console.log(
      `[vocadito] ${clips.length} clips, ${minutes.toFixed(1)} min of singing\n` +
        `  detector: ${fmt(det)}\n  needle:   ${fmt(ndl)}\n` +
        clips
          .map((c) => {
            const m = metrics(c.detectorCounts);
            return `  #${String(c.id).padStart(2)} ${c.seconds.toFixed(1).padStart(5)}s  MACE ${m.mace.toFixed(1).padStart(5)}¢  RPA50 ${(m.rpa50 * 100).toFixed(1).padStart(5)}%  oct ${(m.octaveErrorRate * 100).toFixed(2).padStart(5)}%  recall ${(m.voicingRecall * 100).toFixed(1).padStart(5)}%  fa ${(m.voicingFalseAlarm * 100).toFixed(1).padStart(5)}%`;
          })
          .join('\n'),
    );
  }, 300_000);

  it('detector: pitch accuracy, octave errors and voicing on pooled frames', () => {
    const m = metrics(mergeCounts(clips.map((c) => c.detectorCounts)));
    expect(m.mace).toBeLessThanOrEqual(DETECTOR.maxMace);
    expect(m.rpa10).toBeGreaterThanOrEqual(DETECTOR.minRpa10);
    expect(m.rpa20).toBeGreaterThanOrEqual(DETECTOR.minRpa20);
    expect(m.rpa50).toBeGreaterThanOrEqual(DETECTOR.minRpa50);
    expect(m.octaveErrorRate).toBeLessThanOrEqual(DETECTOR.maxOctaveErrorRate);
    expect(m.voicingRecall).toBeGreaterThanOrEqual(DETECTOR.minVoicingRecall);
    expect(m.voicingFalseAlarm).toBeLessThanOrEqual(DETECTOR.maxVoicingFalseAlarm);
  });

  it('needle: smoothed display pitch stays accurate and rarely drops out', () => {
    const m = metrics(mergeCounts(clips.map((c) => c.needleCounts)));
    expect(m.mace).toBeLessThanOrEqual(NEEDLE.maxMace);
    expect(m.rpa50).toBeGreaterThanOrEqual(NEEDLE.minRpa50);
    expect(m.octaveErrorRate).toBeLessThanOrEqual(NEEDLE.maxOctaveErrorRate);
    expect(m.voicingRecall).toBeGreaterThanOrEqual(NEEDLE.minVoicingRecall);
  });

  it('every clip clears the per-clip floor (no singer or mic is left behind)', () => {
    const failures = clips.flatMap((c) => {
      const m = metrics(c.detectorCounts);
      const why: string[] = [];
      if (m.voicingRecall < PER_CLIP.minVoicingRecall) why.push(`recall ${(m.voicingRecall * 100).toFixed(1)}%`);
      if (m.rpa50 < PER_CLIP.minRpa50) why.push(`RPA50 ${(m.rpa50 * 100).toFixed(1)}%`);
      if (m.octaveErrorRate > PER_CLIP.maxOctaveErrorRate) why.push(`octave ${(m.octaveErrorRate * 100).toFixed(2)}%`);
      return why.length ? [`#${c.id}: ${why.join(', ')}`] : [];
    });
    expect(failures).toEqual([]);
  });

  it('vocal range finder: every note it counts was really held, with no octave errors', () => {
    // Annotated time spent within ±60¢ of each counted note, in ms. A wrong
    // octave would have almost none. The lowest measured is 644 ms: a note
    // repeated over syllables, whose consonants are annotated as unvoiced.
    const support = clips.flatMap((c) => {
      const stepMs = (c.ref.times[1] - c.ref.times[0]) * 1000;
      return c.heldNotes.map((note) => {
        let frames = 0;
        for (const hz of c.ref.hz) if (hz > 0 && Math.abs(hzToMidi(hz) - note) <= 0.6) frames++;
        return { id: c.id, note, ms: Math.round(frames * stepMs) };
      });
    });
    console.log(`[range] ${support.length} held notes in ${clips.filter((c) => c.heldNotes.length).length} clips; least supported: ${JSON.stringify([...support].sort((a, b) => a.ms - b.ms).slice(0, 6))}`);
    expect(support.length).toBeGreaterThan(20);
    expect(support.filter((s) => s.ms < 600)).toEqual([]);
  });

  it('song range: matches the annotated melody, and never includes a note nobody sang', () => {
    const off: string[] = [];
    const invented: string[] = [];
    for (const c of clips) {
      const sung = groupNotes(Array.from(c.ref.hz, (hz, i) => ({ t: c.ref.times[i] * 1000, midi: hzToMidi(hz) })).filter((p) => Number.isFinite(p.midi))).notes;
      const truth = songRange(sung)!;
      const all = [...timePerNote(sung).keys()];
      const text = `#${c.id} annotated ${truth.low}–${truth.high}, heard ${c.melody.low}–${c.melody.high}`;
      if (Math.abs(truth.low - c.melody.low) > 1 || Math.abs(truth.high - c.melody.high) > 1) off.push(text);
      if (c.melody.low < Math.min(...all) - 1 || c.melody.high > Math.max(...all) + 1) invented.push(text);
    }
    console.log(`[song range] ${clips.length - off.length} of ${clips.length} clips within a semitone at both ends. Off: ${off.join('; ')}`);
    expect(invented).toEqual([]);
    // The rest turn on notes held for about as long as the 0.3 s minimum.
    expect(off.length).toBeLessThanOrEqual(4);
  });

  it('timestamps are aligned: the best lag is within the filters’ group delay of the window centre', () => {
    // Sweep a lag applied on top of the window-centre timestamps; the error
    // minimum should sit at 0 to −10 ms (causal HPF/LPF group delay), never
    // half a window away.
    const sweep: { lag: number; mace: number }[] = [];
    for (let lag = -40; lag <= 40; lag += 2.5) {
      const m = metrics(mergeCounts(clips.map((c) => accumulate(emptyCounts(), c.ref, c.detector, lag))));
      sweep.push({ lag, mace: m.mace });
    }
    const best = sweep.reduce((a, b) => (b.mace < a.mace ? b : a));
    expect(best.lag).toBeGreaterThanOrEqual(-10);
    expect(best.lag).toBeLessThanOrEqual(2.5);
    // And the minimum is sharp: ±20 ms off costs clearly more.
    const at = (lag: number) => sweep.find((s) => s.lag === lag)!.mace;
    expect(at(best.lag - 20)).toBeGreaterThan(best.mace + 1);
    expect(at(best.lag + 20)).toBeGreaterThan(best.mace + 1);
  });
});

/**
 * Low-gain microphone simulation: every clip 36 dB quieter (median voice
 * ≈ −60 dBFS) over −86 dBFS converter noise, as on a laptop with AGC off.
 * Guards the gate's absolute minimum floor (DEFAULT_MIN_FLOOR).
 */
describe.skipIf(!AVAILABLE)('real-voice regression: low-gain microphone (−36 dB)', () => {
  const LOW_GAIN_DB = -36;
  const counts: { id: number; counts: F0Counts }[] = [];

  beforeAll(() => {
    const g = 10 ** (LOW_GAIN_DB / 20);
    for (let id = 1; id <= TRACKS; id++) {
      const { sampleRate, samples } = readWav(join(DIR, 'Audio', `vocadito_${id}.wav`));
      const ref = parseF0Csv(readFileSync(join(DIR, 'Annotations', 'F0', `vocadito_${id}_f0.csv`), 'utf8'));
      const quiet = new Float32Array(samples.length);
      let seed = 12345;
      for (let i = 0; i < quiet.length; i++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        quiet[i] = samples[i] * g + 8.7e-5 * ((seed / 2 ** 32 - 0.5) * 2); // uniform, ≈ −86 dBFS RMS
      }
      const rows = track(quiet, sampleRate);
      const detector = rows.map((r) => ({
        tMs: r.frame.timestampMs - r.frame.windowMs / 2,
        hz: r.gateVoiced && r.suppressedBy === null ? r.frame.frequencyHz : null,
      }));
      counts.push({ id, counts: accumulate(emptyCounts(), ref, detector) });
    }
    console.log(`[vocadito ${LOW_GAIN_DB} dB] detector: ${fmt(metrics(mergeCounts(counts.map((c) => c.counts))))}`);
  }, 300_000);

  it('quiet singers on low-gain mics are still heard, without extra false voicing', () => {
    const m = metrics(mergeCounts(counts.map((c) => c.counts)));
    expect(m.voicingRecall).toBeGreaterThanOrEqual(DETECTOR.minVoicingRecall);
    expect(m.voicingFalseAlarm).toBeLessThanOrEqual(DETECTOR.maxVoicingFalseAlarm);
    expect(m.rpa50).toBeGreaterThanOrEqual(DETECTOR.minRpa50);
    expect(m.octaveErrorRate).toBeLessThanOrEqual(DETECTOR.maxOctaveErrorRate);
    const lost = counts.filter((c) => metrics(c.counts).voicingRecall < PER_CLIP.minVoicingRecall).map((c) => `#${c.id}`);
    expect(lost).toEqual([]);
  });
});

/**
 * The mic-check bandwidth test (Bluetooth call-mode detection) on real
 * recordings. 22 Vocadito clips went through a 16 kHz path: their long-term
 * spectrum drops by more than 30 dB between 8 and 10 kHz, exactly like a
 * headset in call mode. The other 18 are full-range, including dull mics and
 * ~11 kHz sources. The whole clip stands in for the spoken "test" step.
 */
describe.skipIf(!AVAILABLE)('mic check: band-limited recordings are told apart (Vocadito)', () => {
  const BAND_LIMITED = new Set([10, 12, 14, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 40]);

  it('flags every 16 kHz-path clip and no full-range clip, with ≥ 8 dB margin', () => {
    const wrong: string[] = [];
    const scores: string[] = [];
    for (let id = 1; id <= TRACKS; id++) {
      const { sampleRate, samples } = readWav(join(DIR, 'Audio', `vocadito_${id}.wav`));
      const noiseRms = quantile(blockRms(samples, sampleRate), 0.1);
      const r = analyzeSpeech(samples, sampleRate, noiseRms);
      const expected = BAND_LIMITED.has(id) ? 'narrowband' : 'wideband';
      const margin = expected === 'narrowband' ? NARROWBAND_DB - r.highBandDb : r.highBandDb - NARROWBAND_DB;
      scores.push(`#${id} ${r.highBandDb.toFixed(1)}`);
      if (r.bandwidth !== expected || margin < 8) wrong.push(`#${id}: ${r.bandwidth} at ${r.highBandDb.toFixed(1)} dB (expected ${expected})`);
    }
    console.log(`[mic check] high band vs voice band (dB): ${scores.join(', ')}`);
    expect(wrong).toEqual([]);
  });
});

if (!AVAILABLE) {
  describe('real-voice regression (Vocadito)', () => {
    it.skip('dataset not downloaded — run `npm run fetch:vocadito` to enable these tests', () => {});
  });
}
