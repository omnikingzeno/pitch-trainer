import { findSungNotes } from '../audio/songRange';
import { encodeStereoWav } from '../audio/stereoWav';
import { BadModelOutputError, SONG_SAMPLE_RATE, partCount, separateSong, type SplitTracks } from './demucs';
import { createRunner, loadModelFiles, preferredBackend, type Backend } from './modelRunner';
import type { SplitProgress, SplitRequest, SplitResponse } from './protocol';

const post = (message: SplitResponse) => (self as unknown as { postMessage(m: SplitResponse): void }).postMessage(message);
const report = (progress: SplitProgress) => post({ type: 'progress', progress });

async function split(song: Int16Array): Promise<SplitTracks> {
  const files = await loadModelFiles((loaded, total) => report({ step: 'download', loaded, total }));
  const attempt = async (backend: Backend) => {
    report({ step: 'prepare' });
    const runner = await createRunner(files, backend);
    report({ step: 'split', done: 0, total: partCount(song.length / 2), backend });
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

const wav = (samples: Int16Array) => encodeStereoWav(samples as Int16Array<ArrayBuffer>, SONG_SAMPLE_RATE);

self.onmessage = async ({ data }: MessageEvent<SplitRequest>) => {
  try {
    const tracks = data.type === 'split' ? await split(data.song) : null;
    const [voice, sampleRate] = data.type === 'split' ? [tracks!.voice, SONG_SAMPLE_RATE] : [data.voice, data.sampleRate];
    const notes = findSungNotes(voice, sampleRate, (fraction) => report({ step: 'notes', fraction }));
    // As files, so that the browser can keep them outside the page's memory.
    post({ type: 'done', tracks: tracks && { voice: wav(tracks.voice), drums: wav(tracks.drums), band: wav(tracks.band) }, notes });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
