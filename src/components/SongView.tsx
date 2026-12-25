import { useEffect, useMemo, useRef, useState } from 'react';
import { resumeAudio } from '../audio/audioContext';
import { downloadBlob } from '../audio/debugCapture';
import { formatTime } from '../audio/formatTime';
import { formatMidi, type NoteFormat } from '../audio/notation';
import { VOICE_RANGE_HIGH_MIDI, VOICE_RANGE_LOW_MIDI } from '../audio/pitchMath';
import { MAX_KEY_SHIFT, fitSong, suggestKey, verdictOf, type Fit } from '../audio/songFit';
import { SongPlayer, renderMusic, type SongTracks } from '../audio/songPlayer';
import { dropEnd, leftOut, placesOf, songRange, timePerNote, type NoteRange } from '../audio/songRange';
import { decodeStereoWav, encodeStereoWav, interleave } from '../audio/stereoWav';
import { SONG_SAMPLE_RATE } from '../separation/demucs';
import type { SavedSong, SavedTracks } from '../state/songStore';
import { latestVocalRange, useProgress } from '../state/progressStore';
import { RangeKeyboard } from './RangeKeyboard';

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const semitones = (n: number) => `${signed(n)} semitone${Math.abs(n) === 1 ? '' : 's'}`;
const keyName = (n: number) => (n === 0 ? 'Original key' : semitones(n));

async function decodeTracks(t: SavedTracks): Promise<SongTracks> {
  const read = (wav: Blob) => decodeStereoWav(wav, SONG_SAMPLE_RATE);
  return { voice: await read(t.voice), drums: t.drums && (await read(t.drums)), band: await read(t.band) };
}

/** The whole backing: band and drums together, in the given key. */
async function musicFile(t: SongTracks, key: number): Promise<Blob> {
  let [left, right] = [t.band.getChannelData(0), t.band.getChannelData(1)];
  if (key !== 0) {
    const shifted = await renderMusic(t, key);
    [left, right] = [shifted.getChannelData(0), shifted.getChannelData(1)];
  } else if (t.drums) {
    const [l, r] = [t.drums.getChannelData(0), t.drums.getChannelData(1)];
    left = left.map((x, i) => x + l[i]);
    right = right.map((x, i) => x + r[i]);
  }
  return encodeStereoWav(interleave(left, right), SONG_SAMPLE_RATE);
}

interface Props {
  song: SavedSong;
  tracks: SavedTracks;
  /** The song's notes are being found again. */
  checking: boolean;
  onChange: (song: SavedSong) => void;
  onClose: () => void;
}

export function SongView({ song, tracks, checking, onChange, onClose }: Props) {
  const progress = useProgress();
  const { notation, saPc } = progress.settings.general;
  const fmt: NoteFormat = { notation, saPc };
  const [audio, setAudio] = useState<SongTracks | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [music, setMusic] = useState(100);
  const [voice, setVoice] = useState(30);
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const player = useRef<SongPlayer | null>(null);
  const creating = useRef(false);

  useEffect(() => {
    let gone = false;
    decodeTracks(tracks).then(
      (t) => !gone && setAudio(t),
      () => !gone && setMessage('This song could not be opened. The device may be low on memory.'),
    );
    return () => {
      gone = true;
      player.current?.dispose();
      player.current = null;
    };
  }, [tracks]);

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setPosition(player.current?.position ?? 0), 200);
    return () => clearInterval(id);
  }, [playing]);

  const withPlayer = async (use: (p: SongPlayer) => void) => {
    if (!audio || creating.current) return;
    try {
      const ctx = await resumeAudio(); // must follow a tap or click
      if (!player.current) {
        creating.current = true;
        const p = await SongPlayer.create(ctx, audio);
        p.setMusicVolume(music / 100);
        p.setVoiceVolume(voice / 100);
        await p.setKey(song.key);
        p.seek(position);
        p.onEnded = () => {
          setPlaying(false);
          setPosition(p.duration);
        };
        player.current = p;
      }
      const p = player.current;
      use(p);
      setPlaying(p.playing);
      setPosition(p.position);
    } catch (err) {
      setMessage(`Could not play the song: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      creating.current = false;
    }
  };

  const togglePlay = () => withPlayer((p) => (p.playing ? p.pause() : p.play()));

  /** Play a moment with the singer clearly audible. */
  const listen = (ms: number) =>
    withPlayer((p) => {
      setVoice(100);
      p.setVoiceVolume(1);
      p.seek(Math.max(0, ms / 1000 - 1));
      if (!p.playing) p.play();
    });

  const seek = (seconds: number) => {
    player.current?.seek(seconds);
    setPosition(seconds);
  };

  const setKey = (key: number) => {
    const k = Math.max(-MAX_KEY_SHIFT, Math.min(MAX_KEY_SHIFT, key));
    onChange({ ...song, key: k });
    void player.current?.setKey(k);
  };

  const download = async (what: string, make: () => Promise<Blob> | Blob, name: string) => {
    setWorking(what);
    setMessage(null);
    try {
      downloadBlob(await make(), `${song.title.replace(/[\\/:*?"<>|]/g, '_')} - ${name}.wav`);
    } catch (err) {
      setMessage(`Could not make the file: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWorking(null);
    }
  };

  return (
    <>
      <header className="mode-header">
        <button className="link-button" onClick={onClose}>
          ← All songs
        </button>
        <h1 className="song-title">{song.title}</h1>
      </header>

      <section className="card" aria-label="Player">
        <div className="song-transport">
          <button className="button primary" onClick={() => void togglePlay()} disabled={!audio}>
            {!audio ? 'Opening…' : playing ? '⏸ Pause' : '▶ Play'}
          </button>
          <input
            type="range"
            min={0}
            max={Math.ceil(song.seconds)}
            step={1}
            value={Math.min(position, song.seconds)}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label="Position"
            aria-valuetext={`${formatTime(position)} of ${formatTime(song.seconds)}`}
          />
          <span className="song-time" data-testid="song-time">
            {formatTime(position)} / {formatTime(song.seconds)}
          </span>
        </div>
        <div className="controls">
          <Volume
            label="Music"
            value={music}
            onChange={(v) => {
              setMusic(v);
              player.current?.setMusicVolume(v / 100);
            }}
          />
          <Volume
            label="Original singer"
            value={voice}
            onChange={(v) => {
              setVoice(v);
              player.current?.setVoiceVolume(v / 100);
            }}
          />
        </div>
        <div className="song-key" role="group" aria-label="Key">
          <button className="button icon" onClick={() => setKey(song.key - 1)} disabled={song.key <= -MAX_KEY_SHIFT} aria-label="Lower the key">
            −
          </button>
          <strong role="status" data-testid="song-key">
            {keyName(song.key)}
          </strong>
          <button className="button icon" onClick={() => setKey(song.key + 1)} disabled={song.key >= MAX_KEY_SHIFT} aria-label="Raise the key">
            +
          </button>
          {song.key !== 0 && (
            <button className="link-button" onClick={() => setKey(0)}>
              Back to the original
            </button>
          )}
        </div>
      </section>

      <SongFitCard song={song} singer={latestVocalRange(progress)} format={fmt} checking={checking} onKey={setKey} onSeek={seek} onListen={(ms) => void listen(ms)} onChange={onChange} />

      <section className="card" aria-labelledby="download-heading">
        <h2 id="download-heading">Download the tracks</h2>
        <p className="muted small">WAV files for your own practice. You can load them here again later, without splitting the song a second time.</p>
        <div className="actions">
          <button
            className="button"
            disabled={!audio || working !== null}
            onClick={() => void download('music', () => musicFile(audio!, 0), 'music')}
          >
            Music
          </button>
          <button className="button" disabled={working !== null} onClick={() => void download('vocals', () => tracks.voice, 'vocals')}>
            Vocals
          </button>
          {song.key !== 0 && (
            <button
              className="button"
              disabled={!audio || working !== null}
              onClick={() => void download('shifted', () => musicFile(audio!, song.key), `music (key ${song.key > 0 ? '+' : ''}${song.key})`)}
            >
              {working === 'shifted' ? 'Making the file…' : `Music in your key (${signed(song.key)})`}
            </button>
          )}
        </div>
        {message && <p className="banner">{message}</p>}
      </section>
    </>
  );
}

function Volume({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="field">
      <span className="field-label">
        {label}: {value === 0 ? 'off' : `${value}%`}
      </span>
      <input type="range" min={0} max={100} step={5} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function octaveHint(fit: Fit): string {
  return fit.octave === 0 ? '' : ` Sing it an octave ${fit.octave < 0 ? 'lower' : 'higher'} than the recording.`;
}

function originalKeyAnswer(fit: Fit): string {
  const n = fit.outside.length;
  const notes = `${n} note${n === 1 ? ' is' : 's are'} outside your range`;
  switch (verdictOf(fit)) {
    case 'yes':
      return 'Yes, you can sing this in the original key.';
    case 'tight':
      return 'Yes, you can reach every note in the original key, but much of it is near the edge of your range.';
    case 'almost':
      return `Almost. In the original key, ${notes}.`;
    case 'no':
      return `Not comfortably. In the original key, ${notes}.`;
  }
}

interface FitProps {
  song: SavedSong;
  singer: NoteRange | null;
  format: NoteFormat;
  checking: boolean;
  onKey: (key: number) => void;
  onSeek: (seconds: number) => void;
  onListen: (ms: number) => void;
  onChange: (song: SavedSong) => void;
}

function SongFitCard({ song, singer, format, checking, onKey, onSeek, onListen, onChange }: FitProps) {
  const { notes, range, key } = song;
  const fits = useMemo(() => {
    if (!range || !singer) return null;
    return { original: fitSong(notes, range, singer, 0), suggested: suggestKey(notes, range, singer), current: fitSong(notes, range, singer, key) };
  }, [notes, range, singer, key]);
  const name = (m: number) => formatMidi(m, format);
  const ignored = range ? leftOut(notes, range) : [];

  return (
    <section className="card" aria-labelledby="fit-heading">
      <h2 id="fit-heading">Can you sing it?</h2>
      {checking && (
        <p className="muted small" role="status">
          Checking the song’s range again with a better method…
        </p>
      )}
      {!range ? (
        <p>No singing was found in this song, so it can’t be compared with your range.</p>
      ) : (
        <>
          <p>
            The song goes from <strong data-testid="song-range">{`${name(range.low)} to ${name(range.high)}`}</strong>
            {singer ? (
              <>
                . You sing <strong>{`${name(singer.low)} to ${name(singer.high)}`}</strong>.
              </>
            ) : (
              '.'
            )}
          </p>
          {!fits || !singer ? (
            <p>
              <a href="#/range">Find your vocal range</a> to see if this song suits you and which key fits best. It takes a minute or two.
            </p>
          ) : (
            <>
              <p data-testid="fit-original">
                <strong>{originalKeyAnswer(fits.original)}</strong>
                {octaveHint(fits.original)}
              </p>
              <p data-testid="fit-suggested">
                {fits.suggested.shift === 0 ? (
                  'The original key already suits you best.'
                ) : (
                  <>
                    Best key for you: <strong>{semitones(fits.suggested.shift)}</strong>.
                    {octaveHint(fits.suggested)}
                    {fits.suggested.outside.length > 0 && ' No key fits every note, but this one comes closest.'}
                  </>
                )}
              </p>
              {fits.suggested.shift !== key && (
                <div className="actions fit-action">
                  <button className="button" onClick={() => onKey(fits.suggested.shift)}>
                    {fits.suggested.shift === 0 ? 'Use the original key' : `Use my best key (${signed(fits.suggested.shift)})`}
                  </button>
                </div>
              )}
              <CurrentKey fit={fits.current} song={song} singer={singer} format={format} onSeek={onSeek} />
            </>
          )}
          <details>
            <summary>Song range looks wrong?</summary>
            <p className="muted small">
              Backing singers or loud instruments can mislead it. Tap a time to listen, and remove a note if it isn’t the main singer.
            </p>
            <ul className="range-ends">
              {(['high', 'low'] as const).map((end) => (
                <li key={end} data-testid={`range-${end}`}>
                  <span>
                    {end === 'high' ? 'Highest' : 'Lowest'}: <strong>{name(range[end])}</strong>
                    <Places at={placesOf(notes, range[end])} what={name(range[end])} onListen={onListen} />
                  </span>
                  {dropEnd(notes, range, end)[end] !== range[end] && (
                    <button
                      className="button small-button"
                      onClick={() => onChange({ ...song, range: dropEnd(notes, range, end), rangeCorrected: true })}
                      aria-label={`${name(range[end])} is not the singer`}
                    >
                      Not the singer
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {ignored.length > 0 && (
              <p className="small" data-testid="left-out">
                Left out, probably a backing singer or an instrument:{' '}
                {ignored.map((m, i) => (
                  <span key={m}>
                    {i > 0 && ', '}
                    <strong>{name(m)}</strong>
                    <Places at={placesOf(notes, m, 1)} what={name(m)} onListen={onListen} />
                  </span>
                ))}
              </p>
            )}
            <p className="muted small">Or set the notes yourself:</p>
            <div className="controls">
              {(['low', 'high'] as const).map((end) => (
                <label key={end} className="field">
                  <span className="field-label">{end === 'low' ? 'Lowest note' : 'Highest note'}</span>
                  <select value={range[end]} onChange={(e) => onChange({ ...song, range: { ...range, [end]: Number(e.target.value) }, rangeCorrected: true })}>
                    {Array.from({ length: VOICE_RANGE_HIGH_MIDI - VOICE_RANGE_LOW_MIDI + 1 }, (_, i) => VOICE_RANGE_LOW_MIDI + i)
                      .filter((m) => (end === 'low' ? m <= range.high : m >= range.low))
                      .map((m) => (
                        <option key={m} value={m}>
                          {name(m)}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
            {song.rangeCorrected && (
              <div className="actions">
                <button className="button small-button" onClick={() => onChange({ ...song, range: songRange(notes), rangeCorrected: false })}>
                  Use what the app heard
                </button>
              </div>
            )}
          </details>
        </>
      )}
    </section>
  );
}

function Places({ at, what, onListen }: { at: number[]; what: string; onListen: (ms: number) => void }) {
  return at.map((ms) => (
    <span key={ms}>
      {' '}
      <button className="link-button" onClick={() => onListen(ms)} aria-label={`Listen to ${what} at ${formatTime(ms / 1000)}`}>
        {formatTime(ms / 1000)}
      </button>
    </span>
  ));
}

function CurrentKey({ fit, song, singer, format, onSeek }: { fit: Fit; song: SavedSong; singer: NoteRange; format: NoteFormat; onSeek: (s: number) => void }) {
  const range = song.range!;
  const outside = fit.outside.map((o) => o.midi);
  const sung = [...timePerNote(song.notes).keys()].filter((m) => m >= range.low && m <= range.high).map((m) => m + fit.shift + fit.octave);
  const high = fit.outside.filter((o) => o.tooHigh);
  const low = fit.outside.filter((o) => !o.tooHigh);
  const list = (label: string, group: typeof high) => {
    if (!group.length) return null;
    const first = Math.min(...group.map((o) => o.firstMs ?? Infinity));
    return (
      <li>
        {label}: <strong>{group.map((o) => formatMidi(o.midi, format)).join(', ')}</strong>
        {Number.isFinite(first) && (
          <>
            {' '}
            <button className="link-button" onClick={() => onSeek(Math.max(0, first / 1000 - 3))}>
              Go to {formatTime(first / 1000)}
            </button>
          </>
        )}
      </li>
    );
  };
  return (
    <div className="fit-current" data-testid="fit-current">
      <h3>{fit.shift === 0 ? 'In the original key' : `In your chosen key (${signed(fit.shift)})`}</h3>
      <RangeKeyboard
        notes={sung}
        outside={outside}
        low={singer.low}
        high={singer.high}
        format={format}
        label={
          outside.length
            ? `Piano keyboard. Outside your range: ${outside.map((m) => formatMidi(m, format)).join(', ')}`
            : 'Piano keyboard. Every note of the song is inside your range.'
        }
      />
      {outside.length === 0 ? (
        <p>✓ Every note is inside your range.</p>
      ) : (
        <ul className="link-list">
          {list('Too high', high)}
          {list('Too low', low)}
        </ul>
      )}
      <p className="muted small">Light keys are your range, dark keys are the song’s notes{outside.length > 0 && ', and red keys are out of your reach'}.</p>
    </div>
  );
}
