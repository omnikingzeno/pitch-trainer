import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resumeAudio } from '../audio/audioContext';
import { MicSession, listInputDevices, type InputDevice, type MicSessionInfo } from '../audio/micSession';
import { formatMidi, formatMidiLong, type NoteFormat } from '../audio/notation';
import { VOICE_RANGE_HIGH_MIDI, VOICE_RANGE_LOW_MIDI } from '../audio/pitchMath';
import { PitchPipeline } from '../audio/pitchPipeline';
import { RangeFinder, SILENT_RANGE_READING, VOICE_TYPES, closestVoiceTypes, formatSpan, type RangeReading } from '../audio/vocalRange';
import { MicDevicePicker } from '../components/MicDevicePicker';
import { RangeKeyboard } from '../components/RangeKeyboard';
import { progressStore, useProgress, withSettings, withVocalRange, withVocalRangeEdit, type VocalRangeRecord } from '../state/progressStore';

/** start → (first note held) → low → high → done */
type Phase = 'start' | 'low' | 'high' | 'done';

interface Hud {
  liveMidi: number | null;
  /** Hold progress in tenths, 0–10. */
  tenths: number;
  notes: readonly number[];
  clipping: boolean;
  humHz: readonly number[];
}

const EMPTY_HUD: Hud = { liveMidi: null, tenths: 0, notes: [], clipping: false, humHz: [] };

export function RangeMode() {
  const progress = useProgress();
  const { notation, saPc, a4Hz } = progress.settings.general;
  const fmt: NoteFormat = { notation, saPc };
  const [phase, setPhase] = useState<Phase>('start');
  const [hud, setHud] = useState<Hud>(EMPTY_HUD);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [info, setInfo] = useState<MicSessionInfo | null>(null);

  const finder = useMemo(() => new RangeFinder(), []);
  const reading = useRef<RangeReading>(SILENT_RANGE_READING);
  const pipeline = useRef<PitchPipeline | null>(null);
  /** Frame times: the latest frame and the latest clipped one. */
  const frameMs = useRef({ now: 0, clip: -Infinity });

  useEffect(() => {
    finder.a4Hz = a4Hz;
  }, [finder, a4Hz]);

  const session = useMemo(
    () =>
      new MicSession({
        onFrame: (frame) => {
          const p = pipeline.current;
          if (!p) return;
          reading.current = finder.update(p.process(frame).pitch);
          frameMs.current.now = frame.timestampMs;
          if (frame.isClipping) frameMs.current.clip = frame.timestampMs;
        },
        onStop: (reason) => {
          setRunning(false);
          reading.current = SILENT_RANGE_READING;
          if (reason === 'hidden') setMessage('Microphone stopped because the tab went to the background. Your notes are kept.');
          else if (reason === 'track-ended') setMessage('The microphone was disconnected or taken by another app. Your notes are kept.');
        },
      }),
    [finder],
  );

  const refreshHud = useCallback(() => {
    const r = reading.current;
    const next: Hud = {
      liveMidi: r.liveMidi,
      tenths: Math.floor(r.progress * 10),
      notes: [...finder.notes],
      clipping: frameMs.current.now - frameMs.current.clip < 1500,
      humHz: pipeline.current?.hum.cachedBucketsHz ?? [],
    };
    setHud((h) =>
      h.liveMidi === next.liveMidi &&
      h.tenths === next.tenths &&
      h.notes.length === next.notes.length &&
      h.clipping === next.clipping &&
      h.humHz.length === next.humHz.length
        ? h
        : next,
    );
    if (finder.notes.length > 0) setPhase((p) => (p === 'start' ? 'low' : p));
  }, [finder]);

  // Coarse ~10 Hz refresh; React never sees per-frame telemetry.
  useEffect(() => {
    if (phase === 'done') return;
    const id = setInterval(refreshHud, 100);
    return () => clearInterval(id);
  }, [phase, refreshHud]);

  const refreshDevices = useCallback(async () => setDevices(await listInputDevices().catch(() => [])), []);
  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  // Release the mic when leaving the page.
  useEffect(() => () => session.stop('user'), [session]);

  const start = async (id = deviceId) => {
    setStarting(true);
    setMessage(null);
    try {
      const ctx = await resumeAudio();
      pipeline.current = new PitchPipeline({ sampleRate: ctx.sampleRate });
      reading.current = SILENT_RANGE_READING;
      frameMs.current = { now: 0, clip: -Infinity };
      setInfo(await session.start({ context: ctx, deviceId: id || undefined }));
      setRunning(true);
      void refreshDevices();
    } catch (err) {
      setMessage(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow microphone access for this site, then try again.'
          : `Could not start the microphone: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setStarting(false);
    }
  };

  const restart = () => {
    session.stop('user');
    finder.reset();
    reading.current = SILENT_RANGE_READING;
    setHud(EMPTY_HUD);
    setSavedAt(null);
    setMessage(null);
    setPhase('start');
    window.scrollTo(0, 0);
  };

  const undo = () => {
    finder.undo();
    refreshHud();
    if (finder.notes.length === 0) setPhase('start');
  };

  const finish = () => {
    const { low, high } = finder;
    if (low === null || high === null || low === high) return;
    session.stop('user');
    const at = new Date().toISOString();
    progressStore.update((p) =>
      // Hold the Note picks its targets from this range from now on.
      withSettings(withVocalRange(p, { at, low, high, breakMidi: null }), 'hold', { voiceType: 'mine' }),
    );
    setSavedAt(at);
    setPhase('done');
  };

  const low = hud.notes.length ? Math.min(...hud.notes) : null;
  const high = hud.notes.length ? Math.max(...hud.notes) : null;
  const result = phase === 'done' ? (progress.vocalRanges.find((r) => r.at === savedAt) ?? null) : null;
  // The result on screen was deleted (from the list below, or in another tab).
  const resultGone = phase === 'done' && result === null;
  useEffect(() => {
    if (!resultGone) return;
    finder.reset();
    setHud(EMPTY_HUD);
    setSavedAt(null);
    setPhase('start');
  }, [resultGone, finder]);
  const lastNote = hud.notes.at(-1);
  const processing = info?.processingFlags && Object.entries(info.processingFlags).filter(([, v]) => v === 'enabled').map(([k]) => k);
  const liveCounted = hud.liveMidi !== null && hud.notes.includes(hud.liveMidi);

  return (
    <div className="mode">
      <header className="mode-header">
        <h1>Vocal Range</h1>
        <p className="lede">Find the lowest and highest notes you can sing. It takes a minute or two.</p>
      </header>

      {result ? (
        <Result record={result} notes={hud.notes} format={fmt} onRestart={restart} />
      ) : (
        <section className="card" aria-labelledby="range-step-heading">
          <ol className="range-steps" aria-label="Steps">
            {(['start', 'low', 'high'] as const).map((p) => (
              <li key={p} aria-current={phase === p ? 'step' : undefined}>
                {{ start: 'Comfortable', low: 'Lowest', high: 'Highest' }[p]}
              </li>
            ))}
          </ol>
          <h2 id="range-step-heading" data-testid="range-step">
            {phase === 'low' ? 'Now go down' : phase === 'high' ? 'Now go up' : 'Sing any comfortable note'}
          </h2>
          <p>
            {phase === 'low'
              ? 'Step down one note at a time, holding each for about a second. Stop at the last note you can still hold.'
              : phase === 'high'
                ? 'Go back to a comfortable note and step up, holding each for about a second. Falsetto and head voice count.'
                : 'Sing “ah” and hold it steady for about a second. Each note you hold is filled in on the keyboard.'}
          </p>
          <p className="muted small">Sing gently, and stop if anything hurts or feels strained.</p>

          <div className="range-live" data-counted={liveCounted ? 'true' : undefined}>
            <span className="range-note" data-testid="range-live" aria-hidden="true">
              {hud.liveMidi === null ? '–' : formatMidi(hud.liveMidi, fmt)}
            </span>
            <div className="range-hold" aria-hidden="true">
              <div className="range-hold-fill" style={{ width: `${liveCounted ? 100 : hud.tenths * 10}%` }} />
            </div>
            <span className="muted small">
              {!running ? 'Microphone off' : hud.liveMidi === null ? 'Listening…' : liveCounted ? '✓ Counted. Try the next note.' : 'Hold it steady…'}
            </span>
          </div>

          <RangeKeyboard notes={hud.notes} low={low} high={high} live={hud.liveMidi} format={fmt} />

          <p className="center" role="status" data-testid="range-so-far">
            {low === null || high === null || lastNote === undefined ? (
              'No notes yet'
            ) : (
              <>
                So far: <strong>{low === high ? formatMidi(low, fmt) : `${formatMidi(low, fmt)} – ${formatMidi(high, fmt)}`}</strong>
                <span className="visually-hidden">. Last note counted: {formatMidiLong(lastNote, fmt)}</span>
              </>
            )}
          </p>
          {(low === VOICE_RANGE_LOW_MIDI || high === VOICE_RANGE_HIGH_MIDI) && (
            <p className="muted small center">
              The app hears {formatMidi(VOICE_RANGE_LOW_MIDI, fmt)} to {formatMidi(VOICE_RANGE_HIGH_MIDI, fmt)}, so your voice may go further than
              it can show.
            </p>
          )}

          <div className="actions center">
            {!running && (
              <button className="button primary" onClick={() => void start()} disabled={starting}>
                {starting ? 'Starting…' : hud.notes.length ? '🎤 Continue' : '🎤 Start singing'}
              </button>
            )}
            {phase === 'low' && low !== null && (
              <button className={running ? 'button primary' : 'button'} onClick={() => setPhase('high')}>
                {formatMidi(low, fmt)} is my lowest
              </button>
            )}
            {phase === 'high' && high !== null && (
              <button className={running ? 'button primary' : 'button'} onClick={finish} disabled={low === high}>
                {formatMidi(high, fmt)} is my highest
              </button>
            )}
          </div>
          {hud.notes.length > 0 && (
            <div className="actions center">
              <button className="button small-button" onClick={undo}>
                Undo {formatMidi(lastNote!, fmt)}
              </button>
              <button className="button small-button" onClick={restart}>
                Start over
              </button>
            </div>
          )}
          <div className="banners">
            {message && <p className="banner">{message}</p>}
            {running && hud.clipping && <p className="banner">⚠ Your mic is clipping. Move back a little or sing a bit softer.</p>}
            {running && hud.humHz.length > 0 && <p className="banner info">Ignoring electrical hum at {hud.humHz.join(', ')} Hz.</p>}
            {running && processing && processing.length > 0 && (
              <p className="banner">⚠ Your browser kept voice processing on ({processing.join(', ')}). Sustained notes may cut out.</p>
            )}
          </div>
        </section>
      )}

      {phase !== 'done' && (
        <section className="card" aria-labelledby="range-settings-heading">
          <h2 id="range-settings-heading">Settings</h2>
          <p className="muted small">
            Low notes are quiet, so a silent room helps. Not picking you up? Run the <a href="#/check">Mic check</a>.
          </p>
          <div className="controls">
            <MicDevicePicker
              devices={devices}
              value={deviceId}
              onChange={(id) => {
                setDeviceId(id);
                if (running) void start(id);
              }}
            />
          </div>
        </section>
      )}

      <History records={progress.vocalRanges} format={fmt} />
    </div>
  );
}

function Result({ record, notes, format, onRestart }: { record: VocalRangeRecord; notes: readonly number[]; format: NoteFormat; onRestart: () => void }) {
  const { low, high, breakMidi } = record;
  const span = high - low;
  const heading = useRef<HTMLHeadingElement>(null);
  // The finish button sits far down the page on a phone: bring the result into view.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, []);
  const types = closestVoiceTypes(low, high).map((t) => VOICE_TYPES[t].label.toLowerCase());
  return (
    <section className="card" aria-labelledby="range-result-heading">
      <h2 id="range-result-heading" ref={heading} tabIndex={-1}>Your vocal range</h2>
      <p className="range-result" data-testid="range-result">
        {formatMidi(low, format)} – {formatMidi(high, format)}
      </p>
      <p className="center">{formatSpan(span)}</p>
      <RangeKeyboard notes={notes} low={low} high={high} format={format} />
      {types.length > 0 && (
        <p>
          Closest to <strong data-testid="range-voice-type">{types.join(' or ')}</strong>.{' '}
          <span className="muted">
            This is only a rough guide: voice type also depends on your tone and on where singing feels comfortable.
          </span>
        </p>
      )}
      <label className="field">
        <span className="field-label">Where does your voice change to falsetto or head voice? (optional)</span>
        <select
          value={breakMidi ?? ''}
          onChange={(e) => {
            const v = e.target.value;
            progressStore.update((p) => withVocalRangeEdit(p, record.at, { breakMidi: v === '' ? null : Number(v) }));
          }}
        >
          <option value="">Not sure</option>
          {Array.from({ length: span + 1 }, (_, i) => low + i).map((m) => (
            <option key={m} value={m}>
              Around {formatMidi(m, format)}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small range-saved">Saved on this device. Hold the Note now picks its notes from this range.</p>
      <div className="actions">
        <a className="button primary" href="#/hold">
          Practise in my range
        </a>
        <button className="button" onClick={onRestart}>
          Test again
        </button>
      </div>
    </section>
  );
}

function History({ records, format }: { records: readonly VocalRangeRecord[]; format: NoteFormat }) {
  if (records.length === 0) return null;
  const range = (r: VocalRangeRecord) => `${formatMidi(r.low, format)} – ${formatMidi(r.high, format)}`;
  return (
    <section className="card" aria-labelledby="range-history-heading">
      <h2 id="range-history-heading">Your results</h2>
      <table className="stats-table range-history" data-testid="range-history">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Range</th>
            <th scope="col">Semitones</th>
            <th scope="col">Voice change</th>
            <th scope="col">
              <span className="visually-hidden">Delete</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {[...records].reverse().map((r) => {
            const date = new Date(r.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
            return (
              <tr key={r.at}>
                <td>{date}</td>
                <td>{range(r)}</td>
                <td>{r.high - r.low}</td>
                <td>{r.breakMidi === null ? '–' : formatMidi(r.breakMidi, format)}</td>
                <td>
                  <button
                    className="link-button"
                    aria-label={`Delete the result ${range(r)} from ${date}`}
                    onClick={() => {
                      if (window.confirm(`Delete the result ${range(r)} from ${date}?`)) progressStore.update((p) => withVocalRangeEdit(p, r.at, null));
                    }}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
