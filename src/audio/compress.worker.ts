import type { SavedTracks } from '../state/songStore';
import { compress, measureDelay, type OpusTrack } from './opus';
import { trackSamples } from './track';

export type CompressResponse = { type: 'progress'; fraction: number } | { type: 'done'; tracks: SavedTracks } | { type: 'error'; message: string };

const post = (message: CompressResponse) => (self as unknown as { postMessage(m: CompressResponse): void }).postMessage(message);

self.onmessage = async ({ data: tracks }: MessageEvent<SavedTracks>) => {
  try {
    const delay = await measureDelay();
    const steps = tracks.drums ? 3 : 2;
    let step = 0;
    const next = async (track: SavedTracks['voice']): Promise<OpusTrack> => {
      if (!(track instanceof Blob)) return track;
      const done = step++;
      return compress(await trackSamples(track), delay, (f) => post({ type: 'progress', fraction: (done + f) / steps }));
    };
    // One at a time, to save memory.
    const voice = await next(tracks.voice);
    const drums = tracks.drums && (await next(tracks.drums));
    post({ type: 'done', tracks: { voice, drums, band: await next(tracks.band) } });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
