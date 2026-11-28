/**
 * Thin AudioWorkletProcessor around DspCore.
 *
 * Bundled by Vite via `import workletUrl from './pitchWorklet.ts?worker&url'`
 * (never `new URL(...)`, which would copy raw TypeScript without bundling).
 * Timestamps come from the audio clock: currentFrame / sampleRate.
 */
import { DspCore, type DspFrame } from './dspCore';
import { PITCH_PROCESSOR_NAME, type FromWorkletMessage, type PitchProcessorOptions, type ToWorkletMessage } from './workletProtocol';

// AudioWorkletGlobalScope globals (not part of TypeScript's DOM lib).
declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: new (options: AudioWorkletNodeOptions) => AudioWorkletProcessor): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

const CAPTURE_PROGRESS_EVERY = 0.1; // fraction

class PitchProcessor extends AudioWorkletProcessor {
  private readonly core: DspCore;
  private alive = true;

  private captureId = -1;
  private captureBuffer: Float32Array | null = null;
  private captureWritten = 0;
  private captureStartFrame = 0;
  private captureNextProgress = CAPTURE_PROGRESS_EVERY;

  private readonly emit = (frame: DspFrame): void => {
    this.post({ type: 'frame', frame });
  };

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    const opts = (options.processorOptions ?? {}) as PitchProcessorOptions;
    this.core = new DspCore({ sampleRate, windowSize: opts.windowSize, hopSize: opts.hopSize });
    if (opts.diagnosticTap) this.core.setDiagnosticTap(true);
    this.port.onmessage = (event: MessageEvent<ToWorkletMessage>) => this.onMessage(event.data);
    this.post({
      type: 'ready',
      sampleRate,
      windowSize: this.core.windowSize,
      hopSize: this.core.currentHopSize,
      diagnosticTap: this.core.diagnosticTapActive,
    });
  }

  private post(message: FromWorkletMessage, transfer?: Transferable[]): void {
    if (transfer) this.port.postMessage(message, transfer);
    else this.port.postMessage(message);
  }

  private onMessage(msg: ToWorkletMessage): void {
    switch (msg.type) {
      case 'setHop':
        this.core.setHopSize(msg.hopSize);
        break;
      case 'setDiagnosticTap':
        this.core.setDiagnosticTap(msg.enabled);
        break;
      case 'startCapture':
        // One allocation per capture request (not per hop).
        this.captureId = msg.id;
        this.captureBuffer = new Float32Array(Math.max(1, Math.round(msg.seconds * sampleRate)));
        this.captureWritten = 0;
        this.captureStartFrame = -1;
        this.captureNextProgress = CAPTURE_PROGRESS_EVERY;
        break;
      case 'cancelCapture':
        this.captureBuffer = null;
        break;
      case 'dispose':
        this.alive = false;
        this.captureBuffer = null;
        this.port.onmessage = null;
        break;
    }
  }

  private captureBlock(input: Float32Array): void {
    const buf = this.captureBuffer;
    if (!buf) return;
    if (this.captureStartFrame < 0) this.captureStartFrame = currentFrame;
    const n = Math.min(input.length, buf.length - this.captureWritten);
    for (let i = 0; i < n; i++) buf[this.captureWritten + i] = input[i];
    this.captureWritten += n;
    const fraction = this.captureWritten / buf.length;
    if (this.captureWritten >= buf.length) {
      this.captureBuffer = null;
      this.post(
        { type: 'capture', id: this.captureId, samples: buf, sampleRate, startFrame: this.captureStartFrame },
        [buf.buffer],
      );
    } else if (fraction >= this.captureNextProgress) {
      this.captureNextProgress += CAPTURE_PROGRESS_EVERY;
      this.post({ type: 'captureProgress', id: this.captureId, fraction });
    }
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.alive) return false;
    const channel = inputs[0]?.[0];
    if (channel && channel.length > 0) {
      this.captureBlock(channel);
      this.core.process(channel, currentFrame, this.emit);
    }
    return true;
  }
}

registerProcessor(PITCH_PROCESSOR_NAME, PitchProcessor);
