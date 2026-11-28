import type { DspFrame } from '../audio/dspCore';

/**
 * Non-React mutable store for ~94 Hz worklet telemetry. rAF loops read
 * `latest` directly; React only subscribes to coarse events.
 */
export interface TelemetryStore {
  readonly latest: DspFrame | null;
  /** Monotonic count of frames pushed (rAF loops compare to skip redraws). */
  readonly version: number;
  push(frame: DspFrame): void;
  /** Start retaining a copy of every frame (for debug capture). */
  startRecording(): void;
  stopRecording(): DspFrame[];
  readonly isRecording: boolean;
  /** Frames/s over the last second of audio-clock time. */
  frameRate(): number;
  reset(): void;
}

export function createTelemetryStore(): TelemetryStore {
  let latest: DspFrame | null = null;
  let version = 0;
  let recording: DspFrame[] | null = null;
  const recentTimes = new Float64Array(256);
  let recentCount = 0;
  let recentNext = 0;

  return {
    get latest() {
      return latest;
    },
    get version() {
      return version;
    },
    get isRecording() {
      return recording !== null;
    },
    push(frame) {
      latest = frame;
      version++;
      recentTimes[recentNext] = frame.timestampMs;
      recentNext = (recentNext + 1) % recentTimes.length;
      if (recentCount < recentTimes.length) recentCount++;
      if (recording) recording.push({ ...frame });
    },
    startRecording() {
      recording = [];
    },
    stopRecording() {
      const out = recording ?? [];
      recording = null;
      return out;
    },
    frameRate() {
      if (recentCount < 2) return 0;
      const newest = recentTimes[(recentNext - 1 + recentTimes.length) % recentTimes.length];
      let n = 0;
      for (let i = 0; i < recentCount; i++) {
        if (newest - recentTimes[i] < 1000) n++;
      }
      return n;
    },
    reset() {
      latest = null;
      version = 0;
      recording = null;
      recentCount = 0;
      recentNext = 0;
    },
  };
}
