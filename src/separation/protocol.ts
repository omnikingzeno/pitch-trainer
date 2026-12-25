import type { SungNote } from '../audio/songRange';
import type { SplitTracks, Stereo } from './demucs';
import type { Backend } from './modelRunner';

/** Page → worker. One worker handles one job and is then terminated. */
export type SplitRequest =
  | { type: 'split'; song: Stereo }
  /** Only find the notes in a voice track that is already separate. */
  | { type: 'notes'; voice: Stereo };

export type SplitProgress =
  | { step: 'download'; loaded: number; total: number }
  | { step: 'prepare' }
  | { step: 'split'; done: number; total: number; backend: Backend }
  | { step: 'notes'; fraction: number };

export type SplitResponse =
  | { type: 'progress'; progress: SplitProgress }
  | { type: 'done'; tracks: SplitTracks | null; notes: SungNote[] }
  | { type: 'error'; message: string };
