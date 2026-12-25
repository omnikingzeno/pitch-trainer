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
  await transact('readwrite', (s, t) => {
    s.put(song);
    t.put(tracks, song.id);
  });
}

export async function updateSong(song: SavedSong): Promise<void> {
  await transact('readwrite', (s) => {
    s.put(song);
  });
}

export async function loadTracks(id: string): Promise<SavedTracks | null> {
  return (await transact<SavedTracks>('readonly', (_, t) => t.get(id))) ?? null;
}

export async function deleteSong(id: string): Promise<void> {
  await transact('readwrite', (s, t) => {
    s.delete(id);
    t.delete(id);
  });
}
