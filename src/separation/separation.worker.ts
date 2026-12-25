import { findSungNotes } from '../audio/songRange';
import { encodeStereoWav } from '../audio/stereoWav';
import { BadModelOutputError, SONG_SAMPLE_RATE, partCount, separateSong, type SplitTracks } from './demucs';
import { DEMUCS, SPLEETER } from './modelManifest';
import { createQuickRunner, createRunner, loadModelFiles, preferredBackend, type Backend } from './modelRunner';
import type { SplitProgress, SplitRequest, SplitResponse, Splitter } from './protocol';
import { quickPartCount, separateQuickly } from './spleeter';

const post = (message: SplitResponse) => (self as unknown as { postMessage(m: SplitResponse): void }).postMessage(message);
const report = (progress: SplitProgress) => post({ type: 'progress', progress });

const onDownload = (loaded: number, total: number) => report({ step: 'download', loaded, total });

async function splitQuickly(song: Int16Array): Promise<SplitTracks> {
  const files = await loadModelFiles(SPLEETER, onDownload);
  report({ step: 'prepare' });
  const runner = await createQuickRunner(files);
  const onPart = (done: number, total: number) => report({ step: 'split', done, total, splitter: 'quick', backend: 'wasm' });
  onPart(0, quickPartCount(song.length / 2));
  try {
    return await separateQuickly(song, runner.run, onPart);
  } finally {
    await runner.release().catch(() => undefined);
  }
}

async function splitWell(song: Int16Array): Promise<SplitTracks> {
  const files = await loadModelFiles(DEMUCS, onDownload);
  const attempt = async (backend: Backend) => {
    report({ step: 'prepare' });
    const runner = await createRunner(files, backend);
    const onPart = (done: number, total: number) => report({ step: 'split', done, total, splitter: 'best', backend });
    onPart(0, partCount(song.length / 2));
    try {
      return await separateSong(song, runner.run, onPart);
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

const split = (song: Int16Array, splitter: Splitter) => (splitter === 'quick' ? splitQuickly(song) : splitWell(song));

const wav = (samples: Int16Array) => encodeStereoWav(samples as Int16Array<ArrayBuffer>, SONG_SAMPLE_RATE);

self.onmessage = async ({ data }: MessageEvent<SplitRequest>) => {
  try {
    const tracks = data.type === 'split' ? await split(data.song, data.splitter) : null;
    const [voice, sampleRate] = data.type === 'split' ? [tracks!.voice, SONG_SAMPLE_RATE] : [data.voice, data.sampleRate];
    const notes = findSungNotes(voice, sampleRate, (fraction) => report({ step: 'notes', fraction }));
    // As files, so that the browser can keep them outside the page's memory.
    post({ type: 'done', tracks: tracks && { voice: wav(tracks.voice), drums: tracks.drums && wav(tracks.drums), band: wav(tracks.band) }, notes });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
