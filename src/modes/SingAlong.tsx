import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTime } from '../audio/formatTime';
import { decodeStereoWav, encodeStereoWav, interleave } from '../audio/stereoWav';
import { NOTES_VERSION, songRange, type SungNote } from '../audio/songRange';
import { SongView } from '../components/SongView';
import { SONG_SAMPLE_RATE } from '../separation/demucs';
import { MODEL_BYTES, MODEL_REPO } from '../separation/modelManifest';
import type { SplitProgress } from '../separation/protocol';
import { CancelledError, startSplitJob, type SplitJob } from '../separation/separate';
import { deleteSong, listSongs, loadTracks, saveSong, updateSong, type SavedSong, type SavedTracks } from '../state/songStore';

/** Longer recordings need more memory than most devices can spare. */
const MAX_SONG_MINUTES = 12;
const MB = 1e6;

const titleOf = (file: File) =>
  file.name
    .replace(/\.[^.]+$/, '')
    .replace(/[ _]-[ _](vocals|music([ _]\(key.*\))?)([ _]?\(\d+\))?$/i, '')
    .slice(0, 120) || 'Untitled song';

async function decode(file: File): Promise<AudioBuffer> {
  let audio: AudioBuffer;
  try {
    audio = await new OfflineAudioContext(2, 1, SONG_SAMPLE_RATE).decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error(`“${file.name}” could not be read. Try an MP3, M4A or WAV file without copy protection.`);
  }
  if (audio.duration < 1) throw new Error(`“${file.name}” is too short.`);
  if (audio.duration > MAX_SONG_MINUTES * 60) throw new Error(`“${file.name}” is longer than ${MAX_SONG_MINUTES} minutes.`);
  return audio;
}

/** Left and right as copies that can be handed to the worker. */
function stereoOf(audio: AudioBuffer): [Float32Array, Float32Array] {
  return [audio.getChannelData(0).slice(), audio.getChannelData(audio.numberOfChannels > 1 ? 1 : 0).slice()];
}

function describe(p: SplitProgress, etaSec: number | null): string {
  switch (p.step) {
    case 'download':
      return `Downloading the song splitter, first time only: ${Math.round(p.loaded / MB)} of ${Math.round(p.total / MB)} MB`;
    case 'prepare':
      return 'Getting the song splitter ready…';
    case 'split':
      return `Splitting part ${Math.min(p.done + 1, p.total)} of ${p.total}${etaSec === null ? '' : etaSec < 60 ? ', less than a minute left' : `, about ${Math.round(etaSec / 60)} min left`}`;
    case 'notes':
      return 'Finding the notes in the song…';
  }
}

function fractionOf(p: SplitProgress): number | undefined {
  switch (p.step) {
    case 'download':
      return p.loaded / p.total;
    case 'prepare':
      return undefined;
    case 'split':
      return p.done / p.total;
    case 'notes':
      return p.fraction;
  }
}

interface OpenSong {
  song: SavedSong;
  tracks: SavedTracks;
}

export function SingAlong() {
  const [songs, setSongs] = useState<SavedSong[] | null>(null);
  const [open, setOpen] = useState<OpenSong | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<SplitProgress | null>(null);
  const [etaSec, setEtaSec] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [voiceFile, setVoiceFile] = useState<File | null>(null);
  const [musicFile, setMusicFile] = useState<File | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const job = useRef<SplitJob | null>(null);
  /** Finds the notes of an already saved song again. */
  const recheck = useRef<SplitJob | null>(null);
  const openSong = useRef<SavedSong | null>(null);
  useEffect(() => {
    openSong.current = open?.song ?? null;
  }, [open]);
  const firstPartAt = useRef(0);

  const refresh = useCallback(async () => {
    try {
      setSongs(await listSongs());
    } catch {
      setSongs([]);
      setMessage('This browser is not letting the app save songs. You can still split one and download the tracks.');
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Leaving the page stops the work.
  useEffect(
    () => () => {
      openSong.current = null;
      job.current?.cancel();
      recheck.current?.cancel();
    },
    [],
  );

  const onProgress = (p: SplitProgress) => {
    setProgress(p);
    if (p.step !== 'split') return setEtaSec(null);
    // The first part includes one-off preparation, so time the ones after it.
    if (p.done <= 1) firstPartAt.current = performance.now();
    else setEtaSec(((performance.now() - firstPartAt.current) / 1000 / (p.done - 1)) * (p.total - p.done));
  };

  const run = async (label: string, work: () => Promise<OpenSong>) => {
    setBusy(label);
    setMessage(null);
    setProgress(null);
    setEtaSec(null);
    try {
      const made = await work();
      try {
        await saveSong(made.song, made.tracks);
      } catch {
        setMessage('There was not enough space to save this song in the app. Download the tracks below to keep them.');
      }
      setOpen(made);
      window.scrollTo(0, 0);
      void refresh();
    } catch (err) {
      if (!(err instanceof CancelledError)) setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      job.current = null;
      setBusy(null);
      setProgress(null);
    }
  };

  const makeSong = (title: string, seconds: number, notes: SungNote[], tracks: SavedTracks): OpenSong => ({
    song: {
      id: crypto.randomUUID(),
      title,
      addedAt: new Date().toISOString(),
      seconds,
      notes,
      notesVersion: NOTES_VERSION,
      range: songRange(notes),
      rangeCorrected: false,
      key: 0,
      bytes: tracks.voice.size + (tracks.drums?.size ?? 0) + tracks.band.size,
    },
    tracks,
  });

  const split = (file: File) =>
    run(file.name, async () => {
      const audio = await decode(file);
      job.current = startSplitJob({ type: 'split', song: stereoOf(audio) }, onProgress);
      const { tracks, notes } = await job.current.result;
      const wav = (samples: Int16Array) => encodeStereoWav(samples as Int16Array<ArrayBuffer>, SONG_SAMPLE_RATE);
      return makeSong(titleOf(file), audio.duration, notes, { voice: wav(tracks!.voice), drums: wav(tracks!.drums), band: wav(tracks!.band) });
    });

  const loadSplitFiles = (voiceTrack: File, musicTrack: File) =>
    run(musicTrack.name, async () => {
      const [voice, music] = await Promise.all([decode(voiceTrack), decode(musicTrack)]);
      if (Math.abs(voice.duration - music.duration) > 2) throw new Error('These two files have different lengths, so they are probably not from the same song.');
      const [left, right] = stereoOf(voice);
      const [musicLeft, musicRight] = stereoOf(music);
      const tracks: SavedTracks = {
        voice: encodeStereoWav(interleave(left, right), SONG_SAMPLE_RATE),
        drums: null,
        band: encodeStereoWav(interleave(musicLeft, musicRight), SONG_SAMPLE_RATE),
      };
      job.current = startSplitJob({ type: 'notes', voice: [left, right] }, onProgress);
      const { notes } = await job.current.result;
      return makeSong(titleOf(musicTrack), music.duration, notes, tracks);
    });

  const openSaved = async (song: SavedSong) => {
    setMessage(null);
    const tracks = await loadTracks(song.id).catch(() => null);
    if (!tracks) return setMessage('This song’s audio is no longer on this device. Please add the song again.');
    openSong.current = song;
    setOpen({ song, tracks });
    window.scrollTo(0, 0);
    if (song.notesVersion !== NOTES_VERSION) void findNotesAgain(song.id, tracks);
  };

  /** Songs saved by an older version of the app get the current way of finding notes. */
  const findNotesAgain = async (id: string, tracks: SavedTracks) => {
    recheck.current?.cancel();
    setChecking(id);
    try {
      const voice = stereoOf(await decodeStereoWav(tracks.voice, SONG_SAMPLE_RATE));
      if (openSong.current?.id !== id) return;
      const work = (recheck.current = startSplitJob({ type: 'notes', voice }, () => {}));
      const { notes } = await work.result;
      const song = openSong.current; // with any changes made meanwhile
      if (song?.id === id) change({ ...song, notes, notesVersion: NOTES_VERSION, range: song.rangeCorrected ? song.range : songRange(notes) });
    } catch {
      // The old notes stay; the next opening tries again.
    } finally {
      setChecking((c) => (c === id ? null : c));
    }
  };

  const close = () => {
    recheck.current?.cancel();
    openSong.current = null;
    setOpen(null);
  };

  const change = (song: SavedSong) => {
    openSong.current = song;
    setOpen((o) => (o && o.song.id === song.id ? { ...o, song } : o));
    setSongs((list) => list?.map((s) => (s.id === song.id ? song : s)) ?? null);
    void updateSong(song).catch(() => undefined);
  };

  const remove = async (song: SavedSong) => {
    if (!window.confirm(`Delete “${song.title}” and its separate tracks from this device?`)) return;
    await deleteSong(song.id).catch(() => undefined);
    void refresh();
  };

  if (open) {
    return (
      <div className="mode">
        {message && <p className="banner">{message}</p>}
        <SongView key={open.song.id} song={open.song} tracks={open.tracks} checking={checking === open.song.id} onChange={change} onClose={close} />
      </div>
    );
  }

  return (
    <div className="mode">
      <header className="mode-header">
        <h1>Sing Along</h1>
        <p className="lede">Separate a song into voice and music, see if it suits your range, and sing over it in a key that fits you.</p>
      </header>

      <section
        className={`card song-drop${dragging ? ' dragging' : ''}`}
        aria-labelledby="add-song-heading"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files[0];
          if (file && !busy) void split(file);
        }}
      >
        <h2 id="add-song-heading">Add a song</h2>
        {busy ? (
          <div>
            <p>
              <strong>{busy}</strong>
            </p>
            <p role="status" data-testid="split-status">
              {progress ? describe(progress, etaSec) : 'Reading the song…'}
            </p>
            <progress className="progress" aria-label="Progress" value={progress ? fractionOf(progress) : undefined} max={1} />
            {progress?.step === 'split' && progress.backend === 'wasm' && (
              <p className="muted small">The graphics chip can’t be used here, so this will take much longer than usual.</p>
            )}
            <p className="muted small">Keep this page open until it finishes.</p>
            <div className="actions">
              <button className="button" onClick={() => job.current?.cancel()} disabled={!progress}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <p>Choose a song from this device, or drop it here. It is processed on your device and never uploaded.</p>
            <label className="button primary file-button">
              Choose a song
              <input
                type="file"
                accept="audio/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void split(file);
                }}
              />
            </label>
            <p className="muted small song-hint">
              The first time, the app downloads a {Math.round(MODEL_BYTES / MB)} MB song splitter and keeps it. A 4-minute song then takes about 2
              minutes on a typical laptop. Best on a computer: phones may run out of memory. Use music you are allowed to copy.
            </p>
            <details>
              <summary>Already have separate voice and music files?</summary>
              <div className="controls">
                <label className="field">
                  <span className="field-label">Vocals file</span>
                  <input type="file" accept="audio/*" onChange={(e) => setVoiceFile(e.target.files?.[0] ?? null)} />
                </label>
                <label className="field">
                  <span className="field-label">Music file</span>
                  <input type="file" accept="audio/*" onChange={(e) => setMusicFile(e.target.files?.[0] ?? null)} />
                </label>
              </div>
              <div className="actions">
                <button
                  className="button"
                  disabled={!voiceFile || !musicFile}
                  onClick={() => {
                    if (voiceFile && musicFile) void loadSplitFiles(voiceFile, musicFile);
                  }}
                >
                  Open these files
                </button>
              </div>
            </details>
          </>
        )}
        {message && <p className="banner">{message}</p>}
      </section>

      {songs && songs.length > 0 && (
        <section className="card" aria-labelledby="songs-heading">
          <h2 id="songs-heading">Your songs</h2>
          <ul className="song-list" data-testid="song-list">
            {songs.map((s) => (
              <li key={s.id}>
                <div>
                  <strong>{s.title}</strong>
                  <br />
                  <small className="muted">
                    {formatTime(s.seconds)} · {Math.round(s.bytes / MB)} MB on this device
                  </small>
                </div>
                <div className="song-list-actions">
                  <button className="button small-button" onClick={() => void openSaved(s)} disabled={busy !== null} aria-label={`Open ${s.title}`}>
                    Open
                  </button>
                  <button className="link-button" onClick={() => void remove(s)} aria-label={`Delete ${s.title}`}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="muted small">
        Songs are separated with Demucs by Meta AI, downloaded from <a href={MODEL_REPO}>Hugging Face</a>.
      </p>
    </div>
  );
}
