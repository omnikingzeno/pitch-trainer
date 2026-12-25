/**
 * Songs the user has split, kept in this browser (IndexedDB) so they open again
 * without splitting. Details and audio are stored apart, so listing is cheap.
 */
import type { OpusTrack } from '../audio/opus';
import type { NoteRange, SungNote } from '../audio/songRange';
import { trackBytes, type Track } from '../audio/track';
import type { Splitter } from '../separation/protocol';

export interface SavedSong {
  id: string;
  title: string;
  addedAt: string;
  seconds: number;
  notes: SungNote[];
  /** The song's tuning, in semitones from A4 = 440 Hz; found along with the notes. */
  tuning?: number;
  /** NOTES_VERSION when the notes were found; missing on the oldest songs. */
  notesVersion?: number;
  /** The melody's range; null if no singing was found. May be corrected by the user. */
  range: NoteRange | null;
  rangeCorrected: boolean;
  /** Key the user last practised in, in semitones from the original. */
  key: number;
  /** What separated it; missing if the user brought separate files, and on older songs. */
  splitter?: Splitter;
  bytes: number;
  /** Whether the tracks were compressed; false if that did not work, missing if not tried yet. */
  compressed?: boolean;
}

/** Either all WAV files or all compressed. */
export interface SavedTracks {
  voice: Track;
  drums: Track | null;
  band: Track;
}

export const tracksBytes = (t: SavedTracks) => trackBytes(t.voice) + (t.drums ? trackBytes(t.drums) : 0) + trackBytes(t.band);

/** WAV files are stored as plain bytes, because Safari can refuse to store Blobs. */
type StoredTrack = ArrayBuffer | Blob | OpusTrack;
/** Songs saved earlier have all tracks in one record; now each has its own, so that only one is in memory at a time. */
type OldTracks = { voice: StoredTrack; drums: StoredTrack | null; band: StoredTrack };

const PARTS = ['voice', 'drums', 'band'] as const;
const trackKey = (id: string, part: keyof SavedTracks) => `${id}/${part}`;

const DB_NAME = 'pitch-trainer-songs';
const SONGS = 'songs';
const TRACKS = 'tracks';

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(SONGS, { keyPath: 'id' });
      request.result.createObjectStore(TRACKS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((err) => {
    opening = null; // allow another try
    throw err;
  });
  return opening;
}

async function transact<T>(mode: IDBTransactionMode, work: (songs: IDBObjectStore, tracks: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([SONGS, TRACKS], mode);
    const request = work(tx.objectStore(SONGS), tx.objectStore(TRACKS));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Could not use this browser’s storage.'));
  });
}

/** Newest first. */
export async function listSongs(): Promise<SavedSong[]> {
  const songs = (await transact<SavedSong[]>('readonly', (s) => s.getAll())) ?? [];
  return songs.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

export async function saveSong(song: SavedSong, tracks: SavedTracks): Promise<void> {
  // Ask the browser not to clear these when space runs low; it may say no.
  void navigator.storage?.persist?.().catch(() => false);
  try {
    for (const part of PARTS) {
      const track = tracks[part];
      const data = track instanceof Blob ? await track.arrayBuffer() : track;
      if (data) await transact('readwrite', (_, t) => void t.put(data, trackKey(song.id, part)));
    }
    await updateSong(song); // last, so that a listed song is always complete
  } catch (err) {
    await deleteSong(song.id).catch(() => undefined);
    throw err;
  }
}

/** Put compressed tracks in place of a song's own, all at once. Does nothing if it was deleted meanwhile. */
export async function replaceTracks(id: string, tracks: SavedTracks): Promise<void> {
  await transact('readwrite', (s, t) => {
    const found = s.get(id) as IDBRequest<SavedSong | undefined>;
    found.onsuccess = () => {
      if (!found.result) return;
      for (const part of PARTS) if (tracks[part]) t.put(tracks[part], trackKey(id, part));
      t.delete(id);
      s.put({ ...found.result, bytes: tracksBytes(tracks), compressed: true } satisfies SavedSong);
    };
  });
}

export async function updateSong(song: SavedSong): Promise<void> {
  await transact('readwrite', (s) => {
    s.put(song);
  });
}

export async function loadTracks(id: string): Promise<SavedTracks | null> {
  const wav = (x: StoredTrack): Track => (x instanceof ArrayBuffer ? new Blob([x], { type: 'audio/wav' }) : x);
  const old = await transact<OldTracks>('readonly', (_, t) => t.get(id));
  if (old) return { voice: wav(old.voice), drums: old.drums && wav(old.drums), band: wav(old.band) };
  const read = async (part: keyof SavedTracks) => {
    const data = await transact<StoredTrack>('readonly', (_, t) => t.get(trackKey(id, part)));
    return data ? wav(data) : null;
  };
  const [voice, drums, band] = [await read('voice'), await read('drums'), await read('band')];
  return voice && band ? { voice, drums, band } : null;
}

export async function deleteSong(id: string): Promise<void> {
  await transact('readwrite', (s, t) => {
    s.delete(id);
    t.delete(id);
    for (const part of PARTS) t.delete(trackKey(id, part));
  });
}
