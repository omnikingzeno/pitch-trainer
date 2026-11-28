/**
 * Main-thread post-processing for worklet frames:
 *   playback lock → noise floor → voicing gate → hum / drone guards → PitchTracker.
 */
import type { DspFrame } from './dspCore';
import { isFrameLocked } from './micSession';
import { DroneBleedGuard, MainsHumGuard, NoiseFloorTracker, VoicingGate } from './noiseTracker';
import { PitchTracker, type TrackedPitch } from './pitchTracker';

export type SuppressedBy = 'lock' | 'hum' | 'drone' | null;

export interface PipelineOutput {
  frame: DspFrame;
  pitch: TrackedPitch;
  /** Gate decision before the stationarity guards. */
  gateVoiced: boolean;
  suppressedBy: SuppressedBy;
  noiseFloorRms: number;
  droneBleedDetected: boolean;
}

export interface PitchPipelineOptions {
  sampleRate: number;
  windowSize?: number;
}

export class PitchPipeline {
  readonly noise = new NoiseFloorTracker();
  readonly gate = new VoicingGate();
  readonly hum = new MainsHumGuard();
  readonly drone = new DroneBleedGuard();
  readonly tracker: PitchTracker;
  private unlockTimeSec: number | null = null;

  constructor(options: PitchPipelineOptions) {
    this.tracker = new PitchTracker({ sampleRate: options.sampleRate, windowSize: options.windowSize });
  }

  /** Drop (and freeze the noise floor on) frames whose window starts before this audio-clock time. */
  setPlaybackLock(unlockTimeSec: number | null): void {
    this.unlockTimeSec = unlockTimeSec;
  }

  setDrone(frequencyHz: number | null): void {
    this.drone.setDrone(frequencyHz);
  }

  process(frame: DspFrame): PipelineOutput {
    const locked = this.unlockTimeSec !== null && isFrameLocked(frame, this.unlockTimeSec);
    if (!locked && this.unlockTimeSec !== null) this.unlockTimeSec = null;

    let gateVoiced = false;
    let suppressedBy: SuppressedBy = null;
    if (locked) {
      suppressedBy = 'lock';
    } else {
      this.noise.update(frame);
      gateVoiced = this.gate.update(frame, this.noise.gateOn);
      if (this.hum.update(frame.timestampMs, gateVoiced, frame.frequencyHz)) {
        suppressedBy = 'hum';
        this.noise.addNoise(frame.rms);
      } else if (this.drone.update(frame.timestampMs, gateVoiced, frame.frequencyHz)) {
        suppressedBy = 'drone';
      }
    }

    const voiced = gateVoiced && suppressedBy === null;
    const pitch = this.tracker.update(frame.timestampMs, voiced, frame.frequencyHz, frame.hopSize as 512 | 1024);
    return {
      frame,
      pitch,
      gateVoiced,
      suppressedBy,
      noiseFloorRms: this.noise.noiseFloorRms,
      droneBleedDetected: this.drone.bleedDetected,
    };
  }

  reset(): void {
    this.noise.reset();
    this.gate.reset();
    this.tracker.reset();
    this.unlockTimeSec = null;
  }
}
