import { describe, expect, it } from 'vitest';
import {
  FALLBACK_OUTPUT_LATENCY_SEC,
  buildMicConstraints,
  computeUnlockTimeSec,
  flagState,
  getAudioSessionType,
  inspectProcessingFlags,
  isFrameLocked,
  setAudioSessionType,
} from '../src/audio/micSession';

describe('processing flag inspection', () => {
  it('treats undefined as unknown, never disabled', () => {
    expect(flagState(undefined)).toBe('unknown');
    expect(flagState(false)).toBe('disabled');
    expect(flagState(true)).toBe('enabled');
    expect(inspectProcessingFlags({ echoCancellation: false })).toEqual({
      echoCancellation: 'disabled',
      noiseSuppression: 'unknown',
      autoGainControl: 'unknown',
    });
  });

  it('requests all browser voice processing off, mono, and an exact device', () => {
    const audio = buildMicConstraints('abc').audio as MediaTrackConstraints;
    expect(audio).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 });
    expect(audio.deviceId).toEqual({ exact: 'abc' });
    expect((buildMicConstraints().audio as MediaTrackConstraints).deviceId).toBeUndefined();
  });
});

describe('navigator.audioSession', () => {
  it('feature-detects and sets the session type', () => {
    const nav = { audioSession: { type: 'auto' as const } };
    expect(setAudioSessionType('play-and-record', nav)).toBe(true);
    expect(getAudioSessionType(nav)).toBe('play-and-record');
    expect(setAudioSessionType('playback', {})).toBe(false);
    expect(getAudioSessionType({})).toBeNull();
  });
});

describe('frame-start half-duplex lock', () => {
  it('sums latencies, substituting 200 ms when outputLatency is unreported', () => {
    const base = { scheduledEndSec: 10, baseLatencySec: 0.01, inputLatencyEstSec: 0.03, cooldownSec: 0.05 };
    expect(computeUnlockTimeSec({ ...base, outputLatencySec: 0.12 })).toBeCloseTo(10.21, 9);
    expect(computeUnlockTimeSec({ ...base, outputLatencySec: 0 })).toBeCloseTo(10.09 + FALLBACK_OUTPUT_LATENCY_SEC, 9);
    expect(computeUnlockTimeSec({ ...base })).toBeCloseTo(10.29, 9);
    expect(computeUnlockTimeSec({ scheduledEndSec: 1 })).toBeCloseTo(1.23, 9);
  });

  it('locks on the analysis-window start, not the frame timestamp', () => {
    const unlock = 2.0;
    const windowMs = 85.33;
    // Window end is past unlock, but its start overlaps the playback tail.
    expect(isFrameLocked({ timestampMs: 2050, windowMs }, unlock)).toBe(true);
    expect(isFrameLocked({ timestampMs: 2000 + windowMs + 0.01, windowMs }, unlock)).toBe(false);
  });
});
