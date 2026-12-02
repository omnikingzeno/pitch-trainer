import type { PipelineOutput } from '../audio/pitchPipeline';
import type { ScoreState } from '../audio/scoringEngine';

/**
 * Non-React store for Mode 2: the rAF meter reads `latest` directly; React
 * polls coarse values (timer, status, banners) at ~10 Hz.
 */
export interface PitchSnapshot {
  output: PipelineOutput;
  score: ScoreState;
}

/** Ring buffer of recent errors from the target, for the pitch-history trail. */
export interface PitchHistory {
  readonly capacity: number;
  /** Audio-clock ms of each frame. */
  readonly t: Float64Array;
  /** Needle error (cents from target); NaN when silent. */
  readonly display: Float64Array;
  /** Vibrato-centred scoring error; NaN while settling or silent. */
  readonly score: Float64Array;
  /** Number of valid entries (≤ capacity). */
  count: number;
  /** Index the next entry is written to. */
  next: number;
}

/** ~10 s at 94 frames/s: enough for the 5 s trail at either hop size. */
export const HISTORY_CAPACITY = 1024;

export interface PitchStore {
  latest: PitchSnapshot | null;
  version: number;
  /** Last audio-clock time a frame reported clipping. */
  lastClipMs: number;
  history: PitchHistory;
  push(snapshot: PitchSnapshot): void;
  reset(): void;
}

export function createPitchStore(capacity = HISTORY_CAPACITY): PitchStore {
  const history: PitchHistory = {
    capacity,
    t: new Float64Array(capacity),
    display: new Float64Array(capacity),
    score: new Float64Array(capacity),
    count: 0,
    next: 0,
  };
  const store: PitchStore = {
    latest: null,
    version: 0,
    lastClipMs: -Infinity,
    history,
    push(snapshot) {
      store.latest = snapshot;
      store.version++;
      if (snapshot.output.frame.isClipping) store.lastClipMs = snapshot.output.frame.timestampMs;
      const i = history.next;
      history.t[i] = snapshot.output.frame.timestampMs;
      history.display[i] = snapshot.score.displayErrorCents ?? NaN;
      history.score[i] = snapshot.score.scoreErrorCents ?? NaN;
      history.next = (i + 1) % capacity;
      if (history.count < capacity) history.count++;
    },
    reset() {
      store.latest = null;
      store.version = 0;
      store.lastClipMs = -Infinity;
      history.count = 0;
      history.next = 0;
    },
  };
  return store;
}

/** Visit history entries from oldest to newest whose time is ≥ fromMs. */
export function forEachRecent(h: PitchHistory, fromMs: number, fn: (t: number, display: number, score: number) => void): void {
  const start = (h.next - h.count + h.capacity) % h.capacity;
  for (let k = 0; k < h.count; k++) {
    const i = (start + k) % h.capacity;
    if (h.t[i] >= fromMs) fn(h.t[i], h.display[i], h.score[i]);
  }
}
