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
import { absCentsToHz } from '../src/audio/pitchMath';
import { DISPLAY_MEDIAN_MS } from '../src/audio/pitchTracker';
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

if (!AVAILABLE) {
  describe('real-voice regression (Vocadito)', () => {
    it.skip('dataset not downloaded — run `npm run fetch:vocadito` to enable these tests', () => {});
  });
}
