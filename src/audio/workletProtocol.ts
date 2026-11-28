import type { DspFrame, HopSize } from './dspCore';

/** Name passed to registerProcessor / new AudioWorkletNode. */
export const PITCH_PROCESSOR_NAME = 'pitch-trainer-dsp';

export interface PitchProcessorOptions {
  windowSize?: number;
  hopSize?: HopSize;
  diagnosticTap?: boolean;
}

export type ToWorkletMessage =
  | { type: 'setHop'; hopSize: HopSize }
  | { type: 'setDiagnosticTap'; enabled: boolean }
  | { type: 'startCapture'; id: number; seconds: number }
  | { type: 'cancelCapture' }
  | { type: 'dispose' };

export type FromWorkletMessage =
  | { type: 'ready'; sampleRate: number; windowSize: number; hopSize: HopSize; diagnosticTap: boolean }
  | { type: 'frame'; frame: DspFrame }
  | {
      type: 'capture';
      id: number;
      /** Raw pre-filter mono PCM (transferred). */
      samples: Float32Array;
      sampleRate: number;
      /** Audio-clock frame index of samples[0]. */
      startFrame: number;
    }
  | { type: 'captureProgress'; id: number; fraction: number };
