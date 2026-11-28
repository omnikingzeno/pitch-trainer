/**
 * Frame-level f0 evaluation against a ground-truth contour (Vocadito-style
 * `time_s,f0_hz` with 0 = unvoiced).
 */

export interface F0Contour {
  /** Evenly spaced times in seconds. */
  times: Float64Array;
  /** Hz; 0 = unvoiced. */
  hz: Float64Array;
}

export interface PredictedFrame {
  /** Time the estimate describes (analysis-window centre), in ms. */
  tMs: number;
  /** Hz; 0 / null = predicted unvoiced. */
  hz: number | null;
}

export interface F0Counts {
  /** Ground-truth voiced frames evaluated (away from voicing boundaries). */
  refVoiced: number;
  refUnvoiced: number;
  /** Ref voiced and predicted voiced. */
  hits: number;
  /** Ref unvoiced but predicted voiced. */
  falseAlarms: number;
  within10: number;
  within20: number;
  within50: number;
  /** |error| within 50¢ of a non-zero multiple of 1200¢. */
  octaveErrors: number;
  absErrors: number[];
}

export interface F0Metrics {
  /** Median absolute cent error over co-voiced frames. */
  mace: number;
  rpa10: number;
  rpa20: number;
  rpa50: number;
  octaveErrorRate: number;
  voicingRecall: number;
  voicingFalseAlarm: number;
  coVoiced: number;
}

export function parseF0Csv(text: string): F0Contour {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(',').map(Number))
    .filter((r) => r.length >= 2 && Number.isFinite(r[0]) && Number.isFinite(r[1]));
  return { times: Float64Array.from(rows, (r) => r[0]), hz: Float64Array.from(rows, (r) => r[1]) };
}

export function emptyCounts(): F0Counts {
  return {
    refVoiced: 0,
    refUnvoiced: 0,
    hits: 0,
    falseAlarms: 0,
    within10: 0,
    within20: 0,
    within50: 0,
    octaveErrors: 0,
    absErrors: [],
  };
}

/** Nearest-index lookup on an evenly spaced contour; -1 outside it. */
function indexAt(ref: F0Contour, tSec: number): number {
  const n = ref.times.length;
  if (n < 2) return -1;
  const step = (ref.times[n - 1] - ref.times[0]) / (n - 1);
  const i = Math.round((tSec - ref.times[0]) / step);
  return i >= 0 && i < n ? i : -1;
}

/** Reference Hz at time t (linear in cents between voiced neighbours), 0 if unvoiced, NaN outside. */
export function refHzAt(ref: F0Contour, tSec: number): number {
  const n = ref.times.length;
  const step = (ref.times[n - 1] - ref.times[0]) / (n - 1);
  const x = (tSec - ref.times[0]) / step;
  const i0 = Math.floor(x);
  if (i0 < 0 || i0 >= n - 1) {
    const i = indexAt(ref, tSec);
    return i < 0 ? NaN : ref.hz[i];
  }
  const a = ref.hz[i0];
  const b = ref.hz[i0 + 1];
  if (a > 0 && b > 0) return a * 2 ** ((Math.log2(b / a) * (x - i0)));
  return x - i0 < 0.5 ? a : b;
}

/**
 * Accumulate counts. Frames whose reference voicing differs anywhere within
 * ±`boundaryGuardMs` of the evaluated time are skipped: annotation boundaries
 * are only accurate to a few frames and a causal window straddles them.
 */
export function accumulate(
  counts: F0Counts,
  ref: F0Contour,
  predicted: readonly PredictedFrame[],
  offsetMs = 0,
  boundaryGuardMs = 25,
): F0Counts {
  for (const p of predicted) {
    const t = (p.tMs + offsetMs) / 1000;
    const r = refHzAt(ref, t);
    if (!Number.isFinite(r)) continue;
    const before = refHzAt(ref, t - boundaryGuardMs / 1000);
    const after = refHzAt(ref, t + boundaryGuardMs / 1000);
    if (!Number.isFinite(before) || !Number.isFinite(after)) continue;
    const refVoiced = r > 0;
    if (before > 0 !== refVoiced || after > 0 !== refVoiced) continue;

    const predVoiced = p.hz !== null && p.hz > 0;
    if (!refVoiced) {
      counts.refUnvoiced++;
      if (predVoiced) counts.falseAlarms++;
      continue;
    }
    counts.refVoiced++;
    if (!predVoiced) continue;
    counts.hits++;
    const err = Math.abs(1200 * Math.log2(p.hz! / r));
    counts.absErrors.push(err);
    if (err <= 10) counts.within10++;
    if (err <= 20) counts.within20++;
    if (err <= 50) counts.within50++;
    const octaves = Math.round(err / 1200);
    if (octaves >= 1 && Math.abs(err - octaves * 1200) <= 50) counts.octaveErrors++;
  }
  return counts;
}

export function median(values: readonly number[]): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function metrics(c: F0Counts): F0Metrics {
  const co = c.hits || 1;
  return {
    mace: median(c.absErrors),
    rpa10: c.within10 / co,
    rpa20: c.within20 / co,
    rpa50: c.within50 / co,
    octaveErrorRate: c.octaveErrors / co,
    voicingRecall: c.hits / (c.refVoiced || 1),
    voicingFalseAlarm: c.falseAlarms / (c.refUnvoiced || 1),
    coVoiced: c.hits,
  };
}

export function mergeCounts(all: readonly F0Counts[]): F0Counts {
  const out = emptyCounts();
  for (const c of all) {
    out.refVoiced += c.refVoiced;
    out.refUnvoiced += c.refUnvoiced;
    out.hits += c.hits;
    out.falseAlarms += c.falseAlarms;
    out.within10 += c.within10;
    out.within20 += c.within20;
    out.within50 += c.within50;
    out.octaveErrors += c.octaveErrors;
    for (const e of c.absErrors) out.absErrors.push(e);
  }
  return out;
}
