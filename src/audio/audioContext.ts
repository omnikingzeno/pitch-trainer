/**
 * One shared AudioContext for playback and (in Mode 2) the microphone, so
 * reference-note scheduling and the half-duplex lock use the same clock.
 */
let shared: AudioContext | null = null;

export function getAudioContext(): AudioContext {
  if (!shared || shared.state === 'closed') shared = new AudioContext({ latencyHint: 'interactive' });
  return shared;
}

/** Must be called from a user gesture the first time (autoplay policy). */
export async function resumeAudio(): Promise<AudioContext> {
  const ctx = getAudioContext();
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}
