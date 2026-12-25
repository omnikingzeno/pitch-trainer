/**
 * Songs the user has split, kept in this browser (IndexedDB) so they open again
 * without splitting. Details and audio are stored apart, so listing is cheap.
 */
import type { NoteRange, SungNote } from '../audio/songRange';

export interface SavedSong {
  id: string;
  title: string;
  addedAt: string;
  seconds: number;
  notes: SungNote[];
  /** NOTES_VERSION when the notes were found; missing on the oldest songs. */
  notesVersion?: number;
  /** The melody's range; null if no singing was found. May be corrected by the user. */
  range: NoteRange | null;
  rangeCorrected: boolean;
  /** Key the user last practised in, in semitones from the original. */
  key: number;
  bytes: number;
}

/** WAV files at SONG_SAMPLE_RATE. */
export interface SavedTracks {
  voice: Blob;
  drums: Blob | null;
  band: Blob;
}

/** Stored as plain bytes, because Safari can refuse to store Blobs. */
type StoredTrack = ArrayBuffer | Blob;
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
      const data = await tracks[part]?.arrayBuffer();
      if (data) await transact('readwrite', (_, t) => void t.put(data, trackKey(song.id, part)));
    }
    await updateSong(song); // last, so that a listed song is always complete
  } catch (err) {
    await deleteSong(song.id).catch(() => undefined);
    throw err;
  }
}

export async function updateSong(song: SavedSong): Promise<void> {
  await transact('readwrite', (s) => {
    s.put(song);
  });
}

export async function loadTracks(id: string): Promise<SavedTracks | null> {
  const wav = (x: StoredTrack) => (x instanceof Blob ? x : new Blob([x], { type: 'audio/wav' }));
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
