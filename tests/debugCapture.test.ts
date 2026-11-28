import { describe, expect, it } from 'vitest';
import { buildCaptureMetadata, captureFileStem, computeCaptureStats, encodeWavFloat32 } from '../src/audio/debugCapture';
import { createTelemetryStore } from '../src/state/telemetryStore';

describe('encodeWavFloat32', () => {
  it('writes a valid IEEE-float mono RIFF/WAVE file', () => {
    const samples = new Float32Array([0, 0.5, -0.25, 1, -1]);
    const buf = encodeWavFloat32(samples, 48000);
    const v = new DataView(buf);
    const tag = (o: number) => String.fromCharCode(...new Uint8Array(buf, o, 4));
    expect(tag(0)).toBe('RIFF');
    expect(v.getUint32(4, true)).toBe(buf.byteLength - 8);
    expect(tag(8)).toBe('WAVE');
    expect(tag(12)).toBe('fmt ');
    expect(v.getUint16(20, true)).toBe(3); // IEEE float
    expect(v.getUint16(22, true)).toBe(1); // mono
    expect(v.getUint32(24, true)).toBe(48000);
    expect(v.getUint16(34, true)).toBe(32);
    expect(tag(38)).toBe('fact');
    expect(v.getUint32(46, true)).toBe(samples.length);
    expect(tag(50)).toBe('data');
    expect(v.getUint32(54, true)).toBe(samples.length * 4);
    const decoded = new Float32Array(buf.slice(58));
    expect(Array.from(decoded)).toEqual(Array.from(samples));
  });
});

describe('capture metadata', () => {
  const base = {
    appVersion: '0.1.0',
    sampleRate: 48000,
    baseLatencySec: 0.01,
    outputLatencySec: null,
    audioSessionType: null,
    trackSettings: { deviceId: 'secret-id', groupId: 'secret-group', echoCancellation: false, sampleRate: 48000 },
    processingFlags: { echoCancellation: 'disabled', noiseSuppression: 'unknown', autoGainControl: 'disabled' } as const,
    devices: [
      { kind: 'audioinput' as const, label: "Alex's AirPods" },
      { kind: 'audioinput' as const, label: 'Built-in Microphone' },
      { kind: 'audiooutput' as const, label: 'Speakers' },
    ],
    selectedInputLabel: 'Built-in Microphone',
    windowSize: 4096,
    hopSize: 512,
    noiseFloorRms: 0.002,
    noiseFloorSamples: 250,
    samples: new Float32Array([0, 0.97, -0.5, 0.1]),
    startFrame: 1234,
    telemetry: [],
    now: new Date('2026-01-02T03:04:05.678Z'),
    userAgent: 'test-agent',
  };

  it('writes license CC0-1.0 only when the user opts in', () => {
    expect(buildCaptureMetadata({ ...base, donateAsCC0: true, includeDeviceLabels: true }).license).toBe('CC0-1.0');
    expect(buildCaptureMetadata({ ...base, donateAsCC0: false, includeDeviceLabels: true }).license).toBeNull();
  });

  it('omits device labels on request and never exports deviceId/groupId', () => {
    const withLabels = buildCaptureMetadata({ ...base, donateAsCC0: false, includeDeviceLabels: true });
    expect(withLabels.devices.inputLabels).toEqual(["Alex's AirPods", 'Built-in Microphone']);
    const without = buildCaptureMetadata({ ...base, donateAsCC0: false, includeDeviceLabels: false });
    expect(without.devices).toEqual({ audioInputCount: 2, audioOutputCount: 1 });
    const json = JSON.stringify(without);
    expect(json).not.toContain('secret-id');
    expect(json).not.toContain('secret-group');
    expect(json).not.toContain('AirPods');
    expect(without.track.settings).toEqual({ echoCancellation: false, sampleRate: 48000 });
  });

  it('computes capture stats', () => {
    const stats = computeCaptureStats(base.samples, 4);
    expect(stats.durationSec).toBe(1);
    expect(stats.rawPeak).toBeCloseTo(0.97, 6);
    expect(stats.clippedSampleCount).toBe(1);
  });

  it('produces filesystem-safe file stems', () => {
    expect(captureFileStem(new Date('2026-01-02T03:04:05.678Z'))).toBe('pitch-trainer-capture_2026-01-02_03-04-05');
  });
});

describe('telemetryStore', () => {
  it('records copies of frames only while recording', () => {
    const store = createTelemetryStore();
    const frame = {
      timestampMs: 0,
      windowMs: 85,
      hopSize: 512,
      frequencyHz: 440,
      clarity: 1,
      rms: 0.1,
      rawPeak: 0.2,
      isClipping: false,
      highBandRatio: null,
    };
    store.push(frame);
    store.startRecording();
    for (let i = 1; i <= 94; i++) store.push({ ...frame, timestampMs: i * 10.6667 });
    const recorded = store.stopRecording();
    store.push(frame);
    expect(recorded).toHaveLength(94);
    expect(store.version).toBe(96);
    expect(store.latest).toBe(frame);
  });
});
