/**
 * Mode-2-only microphone lifecycle, honest settings inspection, iOS
 * audioSession handling and the latency-aware frame-start half-duplex lock.
 */
import type { DspFrame, HopSize } from './dspCore';
import type { FromWorkletMessage } from './workletProtocol';
import { createPitchNode, type PitchNode } from './pitchNode';

// ---------------------------------------------------------------------------
// Processing-flag inspection
// ---------------------------------------------------------------------------

export type ProcessingFlagState = 'disabled' | 'enabled' | 'unknown';

export interface ProcessingFlags {
  echoCancellation: ProcessingFlagState;
  noiseSuppression: ProcessingFlagState;
  autoGainControl: ProcessingFlagState;
}

/** Map a reported setting to a state. `undefined` is 'unknown', never 'disabled'. */
export function flagState(value: unknown): ProcessingFlagState {
  if (value === true) return 'enabled';
  if (value === false) return 'disabled';
  return 'unknown';
}

export function inspectProcessingFlags(settings: Partial<Record<keyof ProcessingFlags, unknown>>): ProcessingFlags {
  return {
    echoCancellation: flagState(settings.echoCancellation),
    noiseSuppression: flagState(settings.noiseSuppression),
    autoGainControl: flagState(settings.autoGainControl),
  };
}

export function buildMicConstraints(deviceId?: string): MediaStreamConstraints {
  return {
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    },
    video: false,
  };
}

// ---------------------------------------------------------------------------
// iOS Safari navigator.audioSession
// ---------------------------------------------------------------------------

export type AudioSessionType = 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';

interface NavigatorWithAudioSession {
  audioSession?: { type: AudioSessionType };
}

export function getAudioSessionType(nav: unknown = globalThis.navigator): AudioSessionType | null {
  return (nav as NavigatorWithAudioSession | undefined)?.audioSession?.type ?? null;
}

/** Feature-detected; returns false where navigator.audioSession is unsupported. */
export function setAudioSessionType(type: AudioSessionType, nav: unknown = globalThis.navigator): boolean {
  const session = (nav as NavigatorWithAudioSession | undefined)?.audioSession;
  if (!session) return false;
  try {
    session.type = type;
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Input devices
// ---------------------------------------------------------------------------

export interface InputDevice {
  deviceId: string;
  label: string;
  groupId: string;
}

export async function listInputDevices(): Promise<InputDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}`, groupId: d.groupId }));
}

// ---------------------------------------------------------------------------
// Frame-start half-duplex lock
// ---------------------------------------------------------------------------

export const FALLBACK_OUTPUT_LATENCY_SEC = 0.2;
export const DEFAULT_INPUT_LATENCY_EST_SEC = 0.03;

export interface UnlockTimeInput {
  /** Audio-clock time at which the scheduled reference playback ends. */
  scheduledEndSec: number;
  /** audioContext.outputLatency; undefined/0 → 200 ms conservative fallback. */
  outputLatencySec?: number;
  baseLatencySec?: number;
  inputLatencyEstSec?: number;
  cooldownSec?: number;
}

export function computeUnlockTimeSec(input: UnlockTimeInput): number {
  const output =
    input.outputLatencySec !== undefined && Number.isFinite(input.outputLatencySec) && input.outputLatencySec > 0
      ? input.outputLatencySec
      : FALLBACK_OUTPUT_LATENCY_SEC;
  return (
    input.scheduledEndSec +
    output +
    (input.baseLatencySec ?? 0) +
    (input.inputLatencyEstSec ?? DEFAULT_INPUT_LATENCY_EST_SEC) +
    (input.cooldownSec ?? 0)
  );
}

/** True when the frame's analysis window starts before the unlock time. */
export function isFrameLocked(frame: Pick<DspFrame, 'timestampMs' | 'windowMs'>, unlockTimeSec: number): boolean {
  return frame.timestampMs - frame.windowMs < unlockTimeSec * 1000;
}

// ---------------------------------------------------------------------------
// MicSession
// ---------------------------------------------------------------------------

export interface MicSessionStartOptions {
  deviceId?: string;
  /** Use this (shared) context instead of creating one; it is not closed on stop. */
  context?: AudioContext;
  hopSize?: HopSize;
  diagnosticTap?: boolean;
}

export interface MicSessionInfo {
  sampleRate: number;
  baseLatencySec: number | null;
  outputLatencySec: number | null;
  trackSettings: MediaTrackSettings;
  processingFlags: ProcessingFlags;
  trackLabel: string;
  audioSessionType: AudioSessionType | null;
  hopSize: HopSize;
  windowSize: number;
}

export interface RawCapture {
  samples: Float32Array;
  sampleRate: number;
  startFrame: number;
}

export type MicStopReason = 'user' | 'hidden' | 'track-ended' | 'error';

export interface MicSessionEvents {
  onFrame?: (frame: DspFrame) => void;
  onStop?: (reason: MicStopReason) => void;
  onCaptureProgress?: (fraction: number) => void;
}

/**
 * Owns the AudioContext, mic stream and DSP worklet for Mode 2 / Debug Capture.
 * Stops all tracks on exit or when the tab is backgrounded so Bluetooth
 * headsets fall back to A2DP for Mode 1.
 */
export class MicSession {
  private context: AudioContext | null = null;
  private ownsContext = false;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private pitch: PitchNode | null = null;
  private info: MicSessionInfo | null = null;
  private captureSeq = 0;
  private pendingCaptures = new Map<number, (capture: RawCapture) => void>();
  private readonly events: MicSessionEvents;

  private readonly onVisibility = () => {
    if (document.visibilityState === 'hidden') this.stop('hidden');
  };

  constructor(events: MicSessionEvents = {}) {
    this.events = events;
  }

  /** The audio clock the worklet timestamps refer to. */
  get audioContext(): AudioContext | null {
    return this.context;
  }

  get isRunning(): boolean {
    return this.context !== null;
  }

  get sessionInfo(): MicSessionInfo | null {
    return this.info;
  }

  async start(options: MicSessionStartOptions = {}): Promise<MicSessionInfo> {
    if (this.context) this.stop('user');
    setAudioSessionType('play-and-record');

    const stream = await navigator.mediaDevices.getUserMedia(buildMicConstraints(options.deviceId));
    try {
      const context = options.context ?? new AudioContext({ latencyHint: 'interactive' });
      this.ownsContext = !options.context;
      await context.resume();
      const pitch = await createPitchNode(context, {
        hopSize: options.hopSize ?? 512,
        diagnosticTap: options.diagnosticTap ?? false,
      });
      const source = context.createMediaStreamSource(stream);
      source.connect(pitch.node);

      const ready = new Promise<FromWorkletMessage & { type: 'ready' }>((resolve) => {
        pitch.onMessage((msg) => {
          if (msg.type === 'ready') resolve(msg);
          this.handleMessage(msg);
        });
      });
      const readyMsg = await ready;

      const track = stream.getAudioTracks()[0];
      track.addEventListener('ended', () => this.stop('track-ended'));
      const trackSettings = track.getSettings();

      this.context = context;
      this.stream = stream;
      this.source = source;
      this.pitch = pitch;
      this.info = {
        sampleRate: context.sampleRate,
        baseLatencySec: finiteOrNull(context.baseLatency),
        outputLatencySec: finiteOrNull(context.outputLatency),
        trackSettings,
        processingFlags: inspectProcessingFlags(trackSettings),
        trackLabel: track.label,
        audioSessionType: getAudioSessionType(),
        hopSize: readyMsg.hopSize,
        windowSize: readyMsg.windowSize,
      };
      document.addEventListener('visibilitychange', this.onVisibility);
      return this.info;
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      setAudioSessionType('playback');
      throw err;
    }
  }

  setHopSize(hopSize: HopSize): void {
    this.pitch?.send({ type: 'setHop', hopSize });
    if (this.info) this.info = { ...this.info, hopSize };
  }

  setDiagnosticTap(enabled: boolean): void {
    this.pitch?.send({ type: 'setDiagnosticTap', enabled });
  }

  /** Record raw pre-filter mono PCM from the worklet (sample-accurate). */
  capture(seconds: number): Promise<RawCapture> {
    if (!this.pitch) return Promise.reject(new Error('Microphone is not running'));
    const id = ++this.captureSeq;
    return new Promise((resolve) => {
      this.pendingCaptures.set(id, resolve);
      this.pitch!.send({ type: 'startCapture', id, seconds });
    });
  }

  /** Refresh latency figures (outputLatency can change after routing settles). */
  refreshLatency(): MicSessionInfo | null {
    if (this.context && this.info) {
      this.info = {
        ...this.info,
        baseLatencySec: finiteOrNull(this.context.baseLatency),
        outputLatencySec: finiteOrNull(this.context.outputLatency),
        audioSessionType: getAudioSessionType(),
      };
    }
    return this.info;
  }

  stop(reason: MicStopReason = 'user'): void {
    if (!this.context) return;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.pitch?.disconnect();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ownsContext) void this.context.close().catch(() => undefined);
    this.context = null;
    this.stream = null;
    this.source = null;
    this.pitch = null;
    this.info = null;
    this.pendingCaptures.clear();
    setAudioSessionType('playback');
    this.events.onStop?.(reason);
  }

  private handleMessage(msg: FromWorkletMessage): void {
    switch (msg.type) {
      case 'frame':
        this.events.onFrame?.(msg.frame);
        break;
      case 'captureProgress':
        this.events.onCaptureProgress?.(msg.fraction);
        break;
      case 'capture': {
        const resolve = this.pendingCaptures.get(msg.id);
        this.pendingCaptures.delete(msg.id);
        resolve?.({ samples: msg.samples, sampleRate: msg.sampleRate, startFrame: msg.startFrame });
        break;
      }
      case 'ready':
        break;
    }
  }
}

function finiteOrNull(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
