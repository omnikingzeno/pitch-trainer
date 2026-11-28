/**
 * Real-browser smoke test harness: runs the production-bundled worklet with a
 * 440 Hz oscillator. Exposed on `window.__pitchTrainerSmoke` by the debug page
 * so Playwright exercises the exact AudioWorkletGlobalScope bundle.
 */
import type { DspFrame } from './dspCore';
import { createPitchNode, workletUrl } from './pitchNode';

export type SmokeMode = 'live' | 'offline';

export interface SmokeResult {
  mode: SmokeMode;
  sampleRate: number;
  ready: boolean;
  frameCount: number;
  medianHz: number;
  centsError: number;
  contextState: string;
  /** URL passed to audioWorklet.addModule() — must be the bundled .js. */
  workletUrl: string;
}

const TARGET_HZ = 440;

export async function runWorkletSmoke(mode: SmokeMode = 'live', seconds = 1.5): Promise<SmokeResult> {
  const sampleRate = 48000;
  const context: BaseAudioContext =
    mode === 'live'
      ? new AudioContext({ sampleRate })
      : new OfflineAudioContext(1, Math.round(sampleRate * seconds), sampleRate);
  if (context instanceof AudioContext) await context.resume();

  const pitch = await createPitchNode(context);
  const frames: DspFrame[] = [];
  let ready = false;
  let lastMessageAt = performance.now();
  pitch.onMessage((msg) => {
    lastMessageAt = performance.now();
    if (msg.type === 'ready') ready = true;
    else if (msg.type === 'frame') frames.push(msg.frame);
  });

  const osc = context.createOscillator();
  osc.frequency.value = TARGET_HZ;
  const gain = context.createGain();
  gain.gain.value = 0.5;
  osc.connect(gain).connect(pitch.node);
  osc.start();

  if (context instanceof OfflineAudioContext) {
    await context.startRendering();
    // Port messages are delivered asynchronously after rendering; wait until quiet.
    await waitFor(() => performance.now() - lastMessageAt > 300, 5000);
  } else {
    await waitFor(() => frames.length >= 40, Math.max(5000, seconds * 4000));
  }

  const contextState = context.state;
  osc.stop();
  pitch.disconnect();
  if (context instanceof AudioContext) await context.close();

  const voiced = frames.filter((f) => f.clarity >= 0.9).map((f) => f.frequencyHz);
  voiced.sort((a, b) => a - b);
  const medianHz = voiced.length ? voiced[voiced.length >> 1] : 0;
  return {
    mode,
    sampleRate: context.sampleRate,
    ready,
    frameCount: frames.length,
    medianHz,
    centsError: medianHz > 0 ? 1200 * Math.log2(medianHz / TARGET_HZ) : NaN,
    contextState,
    workletUrl: new URL(workletUrl, location.href).pathname,
  };
}

function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const start = performance.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (predicate() || performance.now() - start > timeoutMs) resolve();
      else setTimeout(tick, 50);
    };
    tick();
  });
}
