import type { SungNote } from '../audio/songRange';
import type { SavedTracks } from '../state/songStore';
import type { Backend } from './modelRunner';

/** `quick` is Spleeter, `best` is HTDemucs. */
export type Splitter = 'quick' | 'best';

/** Page → worker, with audio as interleaved 16-bit stereo. One worker handles one job and is then terminated. */
export type SplitRequest =
  | { type: 'split'; splitter: Splitter; song: Int16Array<ArrayBuffer> }
  /** Only find the notes in a voice track that is already separate. */
  | { type: 'notes'; voice: Int16Array<ArrayBuffer>; sampleRate: number };

export type SplitProgress =
  | { step: 'download'; loaded: number; total: number }
  | { step: 'prepare' }
  | { step: 'split'; done: number; total: number; splitter: Splitter; backend: Backend }
  | { step: 'notes'; fraction: number };

export type SplitResponse =
  | { type: 'progress'; progress: SplitProgress }
  | { type: 'done'; tracks: SavedTracks | null; notes: SungNote[] }
  | { type: 'error'; message: string };
