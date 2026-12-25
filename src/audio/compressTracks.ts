import { CancelledError } from '../separation/separate';
import type { SavedTracks } from '../state/songStore';
import type { CompressResponse } from './compress.worker';
import { canCompress } from './opus';

export interface CompressJob {
  /** Null if this browser can't, in which case the tracks are best kept as they are. */
  result: Promise<SavedTracks | null>;
  cancel(): void;
}

/** Make a song's tracks about ten times smaller, in the background. */
export function compressTracks(tracks: SavedTracks, onProgress: (fraction: number) => void = () => {}): CompressJob {
  let cancel = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new CancelledError('Cancelled'));
  });
  const work = async () => {
    if (!(await Promise.race([canCompress(), cancelled]))) return null;
    const worker = new Worker(new URL('./compress.worker.ts', import.meta.url), { type: 'module' });
    const answer = new Promise<SavedTracks | null>((resolve) => {
      const giveUp = (why: string) => {
        console.warn('Keeping the tracks uncompressed:', why);
        resolve(null);
      };
      worker.onmessage = ({ data }: MessageEvent<CompressResponse>) => {
        if (data.type === 'progress') onProgress(data.fraction);
        else if (data.type === 'done') resolve(data.tracks);
        else giveUp(data.message);
      };
      worker.onerror = (e) => giveUp(e.message);
    });
    worker.postMessage(tracks);
    return Promise.race([answer, cancelled]).finally(() => worker.terminate());
  };
  return { result: work(), cancel: () => cancel() };
}
