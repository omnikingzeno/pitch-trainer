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

export interface PitchStore {
  latest: PitchSnapshot | null;
  version: number;
  /** Last audio-clock time a frame reported clipping. */
  lastClipMs: number;
  push(snapshot: PitchSnapshot): void;
  reset(): void;
}

export function createPitchStore(): PitchStore {
  const store: PitchStore = {
    latest: null,
    version: 0,
    lastClipMs: -Infinity,
    push(snapshot) {
      store.latest = snapshot;
      store.version++;
      if (snapshot.output.frame.isClipping) store.lastClipMs = snapshot.output.frame.timestampMs;
    },
    reset() {
      store.latest = null;
      store.version = 0;
      store.lastClipMs = -Infinity;
    },
  };
  return store;
}
