/**
 * Milestone 0 Debug Capture: raw pre-filter mono PCM → WAV, plus a JSON
 * snapshot of the device/browser audio stack and per-hop telemetry.
 * Everything stays local until the user chooses to attach it to an issue.
 */
import type { DspFrame } from './dspCore';
import type { AudioSessionType, ProcessingFlags } from './micSession';

export const CAPTURE_SCHEMA_VERSION = 1;
export const DEFAULT_CAPTURE_SECONDS = 5;

/** 32-bit IEEE-float mono WAV (format tag 3) — lossless for Web Audio samples. */
export function encodeWavFloat32(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const dataBytes = samples.length * 4;
  const buffer = new ArrayBuffer(58 + dataBytes);
  const v = new DataView(buffer);
  let p = 0;
  const str = (s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(p++, s.charCodeAt(i));
  };
  const u32 = (x: number) => {
    v.setUint32(p, x, true);
    p += 4;
  };
  const u16 = (x: number) => {
    v.setUint16(p, x, true);
    p += 2;
  };

  str('RIFF');
  u32(buffer.byteLength - 8);
  str('WAVE');
  str('fmt ');
  u32(18); // fmt chunk size (with cbSize)
  u16(3); // WAVE_FORMAT_IEEE_FLOAT
  u16(1); // mono
  u32(sampleRate);
  u32(sampleRate * 4); // byte rate
  u16(4); // block align
  u16(32); // bits per sample
  u16(0); // cbSize
  str('fact');
  u32(4);
  u32(samples.length);
  str('data');
  u32(dataBytes);
  for (let i = 0; i < samples.length; i++, p += 4) v.setFloat32(p, samples[i], true);
  return buffer;
}

export interface DeviceSummary {
  audioInputCount: number;
  audioOutputCount: number;
  /** Omitted when the user opts out (labels may contain personal names). */
  inputLabels?: string[];
  outputLabels?: string[];
  selectedInputLabel?: string;
}

export interface CaptureStats {
  durationSec: number;
  rawPeak: number;
  rawRms: number;
  clippedSampleCount: number;
}

export interface CaptureMetadata {
  schemaVersion: number;
  app: { name: 'pitch-trainer'; version: string; page: 'debug-capture' };
  createdAt: string;
  license: 'CC0-1.0' | null;
  licenseNote: string;
  environment: {
    userAgent: string;
    platform: string | null;
    sampleRate: number;
    baseLatencySec: number | null;
    outputLatencySec: number | null;
    audioSessionType: AudioSessionType | null;
  };
  track: {
    settings: Record<string, unknown>;
    processingFlags: ProcessingFlags;
  };
  devices: DeviceSummary;
  dsp: {
    windowSize: number;
    hopSize: number;
    noiseFloorRms: number;
    noiseFloorSamples: number;
  };
  capture: CaptureStats & { startFrame: number; wavFormat: 'float32-mono' };
  userNotes: string;
  telemetry: DspFrame[];
}

export function computeCaptureStats(samples: Float32Array, sampleRate: number): CaptureStats {
  let peak = 0;
  let sumSq = 0;
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    if (a >= 0.95) clipped++;
    sumSq += samples[i] * samples[i];
  }
  return {
    durationSec: samples.length / sampleRate,
    rawPeak: peak,
    rawRms: samples.length ? Math.sqrt(sumSq / samples.length) : 0,
    clippedSampleCount: clipped,
  };
}

export interface BuildMetadataInput {
  appVersion: string;
  donateAsCC0: boolean;
  includeDeviceLabels: boolean;
  sampleRate: number;
  baseLatencySec: number | null;
  outputLatencySec: number | null;
  audioSessionType: AudioSessionType | null;
  trackSettings: MediaTrackSettings;
  processingFlags: ProcessingFlags;
  devices: MediaDeviceInfo[] | { kind: MediaDeviceKind; label: string }[];
  selectedInputLabel: string;
  windowSize: number;
  hopSize: number;
  noiseFloorRms: number;
  noiseFloorSamples: number;
  samples: Float32Array;
  startFrame: number;
  telemetry: DspFrame[];
  userNotes?: string;
  now?: Date;
  userAgent?: string;
  platform?: string | null;
}

export function buildCaptureMetadata(input: BuildMetadataInput): CaptureMetadata {
  const inputs = input.devices.filter((d) => d.kind === 'audioinput');
  const outputs = input.devices.filter((d) => d.kind === 'audiooutput');
  const devices: DeviceSummary = { audioInputCount: inputs.length, audioOutputCount: outputs.length };
  if (input.includeDeviceLabels) {
    devices.inputLabels = inputs.map((d) => d.label);
    devices.outputLabels = outputs.map((d) => d.label);
    devices.selectedInputLabel = input.selectedInputLabel;
  }
  // deviceId / groupId are never exported.
  const { deviceId: _deviceId, groupId: _groupId, ...settings } = input.trackSettings as MediaTrackSettings & {
    deviceId?: string;
    groupId?: string;
  };

  return {
    schemaVersion: CAPTURE_SCHEMA_VERSION,
    app: { name: 'pitch-trainer', version: input.appVersion, page: 'debug-capture' },
    createdAt: (input.now ?? new Date()).toISOString(),
    license: input.donateAsCC0 ? 'CC0-1.0' : null,
    licenseNote: input.donateAsCC0
      ? 'Donated by the recorder under CC0-1.0 for use as a public test fixture.'
      : 'Not licensed for redistribution; shared for diagnosis only.',
    environment: {
      userAgent: input.userAgent ?? globalThis.navigator?.userAgent ?? 'unknown',
      platform: input.platform ?? null,
      sampleRate: input.sampleRate,
      baseLatencySec: input.baseLatencySec,
      outputLatencySec: input.outputLatencySec,
      audioSessionType: input.audioSessionType,
    },
    track: { settings: { ...settings }, processingFlags: input.processingFlags },
    devices,
    dsp: {
      windowSize: input.windowSize,
      hopSize: input.hopSize,
      noiseFloorRms: input.noiseFloorRms,
      noiseFloorSamples: input.noiseFloorSamples,
    },
    capture: {
      ...computeCaptureStats(input.samples, input.sampleRate),
      startFrame: input.startFrame,
      wavFormat: 'float32-mono',
    },
    userNotes: input.userNotes ?? '',
    telemetry: input.telemetry,
  };
}

export function captureFileStem(date = new Date()): string {
  const iso = date.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
  return `pitch-trainer-capture_${iso}`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
