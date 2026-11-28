import workletUrl from './pitchWorklet.ts?worker&url';
import { PITCH_PROCESSOR_NAME, type FromWorkletMessage, type PitchProcessorOptions, type ToWorkletMessage } from './workletProtocol';

export { workletUrl };

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

/** addModule() the Vite-bundled worklet once per context. */
export function loadPitchWorklet(context: BaseAudioContext): Promise<void> {
  let p = loaded.get(context);
  if (!p) {
    p = context.audioWorklet.addModule(workletUrl);
    loaded.set(context, p);
    p.catch(() => loaded.delete(context));
  }
  return p;
}

export interface PitchNode {
  node: AudioWorkletNode;
  /** Silent sink keeping the worklet pulled (WebKit suspends unconnected worklets). */
  sink: GainNode;
  send(message: ToWorkletMessage): void;
  onMessage(handler: (message: FromWorkletMessage) => void): void;
  disconnect(): void;
}

export async function createPitchNode(context: BaseAudioContext, options: PitchProcessorOptions = {}): Promise<PitchNode> {
  await loadPitchWorklet(context);
  const node = new AudioWorkletNode(context, PITCH_PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 1,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: options,
  });
  const sink = context.createGain();
  sink.gain.value = 0;
  node.connect(sink).connect(context.destination);
  return {
    node,
    sink,
    send: (message) => node.port.postMessage(message),
    onMessage: (handler) => {
      node.port.onmessage = (event: MessageEvent<FromWorkletMessage>) => handler(event.data);
    },
    disconnect: () => {
      node.port.postMessage({ type: 'dispose' } satisfies ToWorkletMessage);
      node.port.onmessage = null;
      node.disconnect();
      sink.disconnect();
    },
  };
}
