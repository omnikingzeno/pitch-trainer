import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTime } from '../audio/formatTime';
import { compressTracks, type CompressJob } from '../audio/compressTracks';
import { canCompress } from '../audio/opus';
import { encodeStereoWav, interleave } from '../audio/stereoWav';
import { NOTES_VERSION, songRange, type Melody } from '../audio/songRange';
import { trackRate, trackSamples } from '../audio/track';
import { SongView } from '../components/SongView';
import { SplitterChoice, useSplitter } from '../components/SplitterChoice';
import { SONG_SAMPLE_RATE, TRACK_GAIN } from '../separation/demucs';
import { MODEL_REPO, SPLEETER_REPO } from '../separation/modelManifest';
import type { SplitProgress, Splitter } from '../separation/protocol';
import { CancelledError, startSplitJob, type SplitJob } from '../separation/separate';
import { deleteSong, listSongs, loadTracks, replaceTracks, saveSong, tracksBytes, updateSong, type SavedSong, type SavedTracks } from '../state/songStore';

/** Longer recordings need more memory than most devices can spare. */
const MAX_SONG_MINUTES = 12;
const MB = 1e6;

const titleOf = (file: File) =>
  file.name
    .replace(/\.[^.]+$/, '')
    .replace(/[ _]-[ _](vocals|music([ _]\(key.*\))?)([ _]?\(\d+\))?$/i, '')
    .slice(0, 120) || 'Untitled song';

/** A file as interleaved 16-bit stereo; the much larger decoded audio is not kept. */
async function decode(file: File, gain = 1): Promise<Int16Array<ArrayBuffer>> {
  let audio: AudioBuffer;
  try {
    audio = await new OfflineAudioContext(2, 1, SONG_SAMPLE_RATE).decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error(`“${file.name}” could not be read. Try an MP3, M4A or WAV file without copy protection.`);
  }
  if (audio.duration < 1) throw new Error(`“${file.name}” is too short.`);
  if (audio.duration > MAX_SONG_MINUTES * 60) throw new Error(`“${file.name}” is longer than ${MAX_SONG_MINUTES} minutes.`);
  return interleave(audio.getChannelData(0), audio.getChannelData(audio.numberOfChannels > 1 ? 1 : 0), gain);
}

const secondsOf = (samples: Int16Array) => samples.length / 2 / SONG_SAMPLE_RATE;

/** Saving comes after the splitter's own steps. */
type Progress = SplitProgress | { step: 'save'; fraction: number };

function describe(p: Progress, etaSec: number | null): string {
  switch (p.step) {
    case 'download':
      return `Downloading the song splitter, first time only: ${Math.round(p.loaded / MB)} of ${Math.round(p.total / MB)} MB`;
    case 'prepare':
      return 'Getting the song splitter ready…';
    case 'split':
      return `Splitting part ${Math.min(p.done + 1, p.total)} of ${p.total}${etaSec === null ? '' : etaSec < 60 ? ', less than a minute left' : `, about ${Math.round(etaSec / 60)} min left`}`;
    case 'notes':
      return 'Finding the notes in the song…';
    case 'save':
      return 'Saving the song…';
  }
}

function fractionOf(p: Progress): number | undefined {
  switch (p.step) {
    case 'download':
      return p.loaded / p.total;
    case 'prepare':
      return undefined;
    case 'split':
      return p.done / p.total;
    case 'notes':
    case 'save':
      return p.fraction;
  }
}

interface OpenSong {
  song: SavedSong;
  tracks: SavedTracks;
}

export function SingAlong() {
  const splitter = useSplitter();
  const [songs, setSongs] = useState<SavedSong[] | null>(null);
  const [open, setOpen] = useState<OpenSong | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [etaSec, setEtaSec] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [voiceFile, setVoiceFile] = useState<File | null>(null);
  const [musicFile, setMusicFile] = useState<File | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  /** The saved song being made smaller. */
  const [shrinking, setShrinking] = useState<string | null>(null);
  const job = useRef<SplitJob | CompressJob | null>(null);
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

  // Songs saved before tracks were compressed get smaller while nothing else is going on.
  const unshrunk = busy || open ? undefined : songs?.find((s) => s.compressed === undefined);
  const unshrunkId = unshrunk?.id;
  useEffect(() => {
    if (!unshrunkId) return;
    let work: CompressJob | null = null;
    let stopped = false;
    const shrink = async () => {
      const tracks = (await canCompress()) ? await loadTracks(unshrunkId) : null;
      if (!tracks || stopped) return;
      setShrinking(unshrunkId);
      work = compressTracks(tracks);
      const smaller = await work.result;
      if (stopped) return;
      if (smaller) await replaceTracks(unshrunkId, smaller);
      const saved = (await listSongs()).map((s) => (s.id === unshrunkId ? { ...s, compressed: smaller !== null } : s));
      if (!stopped) setSongs(saved);
    };
    void shrink()
      .catch(() => undefined) // stays as it was
      .finally(() => setShrinking((id) => (id === unshrunkId ? null : id)));
    return () => {
      stopped = true;
      work?.cancel();
    };
  }, [unshrunkId]);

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
      setProgress({ step: 'save', fraction: 0 });
      setEtaSec(null);
      const saving = (job.current = compressTracks(made.tracks, (fraction) => setProgress({ step: 'save', fraction })));
      const smaller = await saving.result;
      const kept = smaller ?? made.tracks;
      made.song = { ...made.song, bytes: tracksBytes(kept), compressed: smaller !== null };
      try {
        await saveSong(made.song, kept);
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

  const makeSong = (title: string, seconds: number, { notes, tuning }: Melody, tracks: SavedTracks, usedSplitter?: Splitter): OpenSong => ({
    song: {
      id: crypto.randomUUID(),
      title,
      addedAt: new Date().toISOString(),
      seconds,
      notes,
      tuning,
      notesVersion: NOTES_VERSION,
      range: songRange(notes),
      rangeCorrected: false,
      key: 0,
      splitter: usedSplitter,
      bytes: tracksBytes(tracks),
    },
    tracks,
  });

  const split = (file: File) =>
    run(file.name, async () => {
      const song = await decode(file, TRACK_GAIN);
      const seconds = secondsOf(song);
      const work = (job.current = startSplitJob({ type: 'split', splitter, song }, onProgress));
      const { tracks, melody } = await work.result;
      return makeSong(titleOf(file), seconds, melody, tracks!, splitter);
    });

  const loadSplitFiles = (voiceTrack: File, musicTrack: File) =>
    run(musicTrack.name, async () => {
      // One after the other: decoding takes a lot of memory for a moment.
      const music = await decode(musicTrack);
      const seconds = secondsOf(music);
      const band = encodeStereoWav(music, SONG_SAMPLE_RATE);
      const voice = await decode(voiceTrack);
      if (Math.abs(secondsOf(voice) - seconds) > 2) throw new Error('These two files have different lengths, so they are probably not from the same song.');
      const tracks: SavedTracks = { voice: encodeStereoWav(voice, SONG_SAMPLE_RATE), drums: null, band };
      const work = (job.current = startSplitJob({ type: 'notes', voice, sampleRate: SONG_SAMPLE_RATE }, onProgress));
      const { melody } = await work.result;
      return makeSong(titleOf(musicTrack), seconds, melody, tracks);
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
      const voice = await trackSamples(tracks.voice);
      if (openSong.current?.id !== id) return;
      const work = (recheck.current = startSplitJob({ type: 'notes', voice, sampleRate: trackRate(tracks.voice) }, () => {}));
      const { notes, tuning } = (await work.result).melody;
      const song = openSong.current; // with any changes made meanwhile
      if (song?.id === id) change({ ...song, notes, tuning, notesVersion: NOTES_VERSION, range: song.rangeCorrected ? song.range : songRange(notes) });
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
            {progress?.step === 'split' && progress.splitter === 'best' && progress.backend === 'wasm' && (
              <p className="muted small">
                The graphics chip can’t be used here, so this will take much longer than usual. To save time, cancel and choose Quick instead.
              </p>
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
            <SplitterChoice />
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
            <p className="muted small song-hint">Use music you are allowed to copy.</p>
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
                    {formatTime(s.seconds)} · {Math.max(1, Math.round(s.bytes / MB))} MB on this device
                    {s.splitter === 'quick' && ' · quick split'}
                    {shrinking === s.id && ' · making it smaller…'}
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
        Songs are separated with <a href={SPLEETER_REPO}>Spleeter</a> by Deezer (Quick) or <a href={MODEL_REPO}>Demucs</a> by Meta AI (Best quality),
        downloaded from Hugging Face.
      </p>
    </div>
  );
}
