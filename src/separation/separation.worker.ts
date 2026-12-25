import { findSungNotes } from '../audio/songRange';
import { BadModelOutputError, SONG_SAMPLE_RATE, TRACK_GAIN, partCount, separateSong, type SplitTracks, type Stereo } from './demucs';
import { createRunner, loadModelFiles, preferredBackend, type Backend } from './modelRunner';
import type { SplitProgress, SplitRequest, SplitResponse } from './protocol';

const post = (message: SplitResponse, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: SplitResponse, t: Transferable[]): void }).postMessage(message, transfer);
const report = (progress: SplitProgress) => post({ type: 'progress', progress });

async function split(song: Stereo): Promise<SplitTracks> {
  const files = await loadModelFiles((loaded, total) => report({ step: 'download', loaded, total }));
  const attempt = async (backend: Backend) => {
    report({ step: 'prepare' });
    const runner = await createRunner(files, backend);
    report({ step: 'split', done: 0, total: partCount(song[0].length), backend });
    try {
      return await separateSong(song, runner.run, (done, total) => report({ step: 'split', done, total, backend }));
    } finally {
      await runner.release().catch(() => undefined);
    }
  };
  const backend = await preferredBackend();
  if (backend === 'wasm') return attempt('wasm');
  try {
    return await attempt('webgpu');
  } catch (err) {
    // Wrong results or a driver failure: the CPU is slower but dependable.
    console.warn(err instanceof BadModelOutputError ? err.message : `Graphics chip failed: ${String(err)}`, 'Retrying on the processor.');
    return attempt('wasm');
  }
}

/** Left and right at the original level, from an interleaved track. */
function stereoOf(track: Int16Array): Stereo {
  const side = (offset: number) => Float32Array.from({ length: track.length / 2 }, (_, i) => track[2 * i + offset] / (32767 * TRACK_GAIN));
  return [side(0), side(1)];
}

self.onmessage = async ({ data }: MessageEvent<SplitRequest>) => {
  try {
    const tracks = data.type === 'split' ? await split(data.song) : null;
    const voice = data.type === 'split' ? stereoOf(tracks!.voice) : data.voice;
    const notes = findSungNotes(voice, SONG_SAMPLE_RATE, (fraction) => report({ step: 'notes', fraction }));
    post({ type: 'done', tracks, notes }, tracks ? [tracks.voice.buffer, tracks.drums.buffer, tracks.band.buffer] : []);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
