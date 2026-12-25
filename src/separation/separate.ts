import type { SungNote } from '../audio/songRange';
import type { SplitTracks } from './demucs';
import type { SplitProgress, SplitRequest, SplitResponse } from './protocol';

export interface SplitJob {
  result: Promise<{ tracks: SplitTracks | null; notes: SungNote[] }>;
  cancel(): void;
}

export class CancelledError extends Error {
  override name = 'CancelledError';
}

/** Run one job in its own worker. The request's audio is moved to the worker, not copied. */
export function startSplitJob(request: SplitRequest, onProgress: (p: SplitProgress) => void): SplitJob {
  const worker = new Worker(new URL('./separation.worker.ts', import.meta.url), { type: 'module' });
  let cancel = () => {};
  const result = new Promise<{ tracks: SplitTracks | null; notes: SungNote[] }>((resolve, reject) => {
    cancel = () => reject(new CancelledError('Cancelled'));
    worker.onmessage = ({ data }: MessageEvent<SplitResponse>) => {
      if (data.type === 'progress') onProgress(data.progress);
      else if (data.type === 'done') resolve({ tracks: data.tracks, notes: data.notes });
      else reject(new Error(data.message));
    };
    worker.onerror = (e) => reject(new Error(e.message || 'The splitter stopped unexpectedly. The song may need more memory than this device has.'));
  }).finally(() => worker.terminate());
  worker.postMessage(request, (request.type === 'split' ? request.song : request.voice).map((c) => c.buffer));
  return { result, cancel: () => cancel() };
}
