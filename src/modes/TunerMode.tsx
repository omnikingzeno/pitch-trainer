import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resumeAudio } from '../audio/audioContext';
import { MicSession, listInputDevices, type InputDevice, type MicSessionInfo } from '../audio/micSession';
import { formatMidi, formatMidiLong } from '../audio/notation';
import { PitchPipeline } from '../audio/pitchPipeline';
import { INSTRUMENTS, SILENT_READING, TUNER_IN_TUNE_CENTS, Tuner, instrumentStrings, isInstrumentId, type InstrumentId, type TunerReading } from '../audio/tuner';
import { MicDevicePicker } from '../components/MicDevicePicker';
import { PitchTrail } from '../components/PitchTrail';
import { TunerMeter } from '../components/TunerMeter';
import { createPitchStore } from '../state/pitchStore';
import { progressStore, useProgress, withSettings } from '../state/progressStore';

interface Hud {
  targetMidi: number | null;
  clipping: boolean;
  humHz: number[];
}

const EMPTY_HUD: Hud = { targetMidi: null, clipping: false, humHz: [] };

export function TunerMode() {
  const progress = useProgress();
  const { notation, saPc, a4Hz } = progress.settings.general;
  const fmt = { notation, saPc };
  const instrument: InstrumentId = isInstrumentId(progress.settings.tuner.instrument) ? progress.settings.tuner.instrument : 'chromatic';
  const strings = useMemo(() => instrumentStrings(instrument), [instrument]);
  const [locked, setLocked] = useState<number | null>(null);
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [info, setInfo] = useState<MicSessionInfo | null>(null);
  const [hud, setHud] = useState<Hud>(EMPTY_HUD);

  const store = useMemo(() => createPitchStore(), []);
  const tuner = useMemo(() => new Tuner(), []);
  const reading = useRef<TunerReading>(SILENT_READING);
  const pipeline = useRef<PitchPipeline | null>(null);

  useEffect(() => {
    tuner.configure({ a4Hz, candidates: strings, locked });
  }, [tuner, a4Hz, strings, locked]);

  const session = useMemo(
    () =>
      new MicSession({
        onFrame: (frame) => {
          const p = pipeline.current;
          if (!p) return;
          const output = p.process(frame);
          const r = tuner.update(output.pitch);
          reading.current = r;
          store.push({
            output,
            score: {
              status: r.status,
              displayErrorCents: r.needleCents,
              scoreErrorCents: output.pitch.scoringAbsCents === null ? null : r.cents,
              holdMs: 0,
              bestHoldMs: 0,
            },
          });
        },
        onStop: (reason) => {
          setRunning(false);
          reading.current = SILENT_READING;
          store.version++; // let the meter redraw as silent
          if (reason === 'hidden') setMessage('Microphone stopped because the tab went to the background.');
          else if (reason === 'track-ended') setMessage('The microphone was disconnected or taken by another app.');
        },
      }),
    [store, tuner],
  );

  // Coarse ~10 Hz refresh for the string highlight and banners.
  useEffect(() => {
    const id = setInterval(() => {
      const snap = store.latest;
      const next: Hud = {
        targetMidi: reading.current.targetMidi,
        clipping: snap ? snap.output.frame.timestampMs - store.lastClipMs < 1500 : false,
        humHz: pipeline.current?.hum.cachedBucketsHz ?? [],
      };
      setHud((h) => (h.targetMidi === next.targetMidi && h.clipping === next.clipping && h.humHz.length === next.humHz.length ? h : next));
    }, 100);
    return () => clearInterval(id);
  }, [store]);

  const refreshDevices = useCallback(async () => setDevices(await listInputDevices().catch(() => [])), []);
  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  // Release the mic when leaving the tuner.
  useEffect(() => () => session.stop('user'), [session]);

  const start = async (id = deviceId) => {
    setStarting(true);
    setMessage(null);
    try {
      const ctx = await resumeAudio();
      pipeline.current = new PitchPipeline({ sampleRate: ctx.sampleRate });
      store.reset();
      tuner.reset();
      reading.current = SILENT_READING;
      const sessionInfo = await session.start({ context: ctx, deviceId: id || undefined });
      setInfo(sessionInfo);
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

  const chooseInstrument = (id: string) => {
    setLocked(null);
    progressStore.update((p) => withSettings(p, 'tuner', { instrument: id }));
  };

  const processing = info?.processingFlags && Object.entries(info.processingFlags).filter(([, v]) => v === 'enabled').map(([k]) => k);

  return (
    <div className="mode">
      <header className="mode-header">
        <h1>Tuner</h1>
        <p className="lede">Play a note on your instrument and tune until the needle sits in the middle.</p>
      </header>

      <section className="card" aria-labelledby="tuner-heading">
        <h2 id="tuner-heading" className="visually-hidden">
          Tuner
        </h2>
        <label className="field tuner-instrument">
          <span className="field-label">Instrument</span>
          <select value={instrument} onChange={(e) => chooseInstrument(e.target.value)}>
            {Object.entries(INSTRUMENTS).map(([id, inst]) => (
              <option key={id} value={id}>
                {inst.label}
                {inst.strings ? ` (${inst.strings.map((s) => s.replace(/\d+$/, '')).join(' ')})` : ''}
              </option>
            ))}
          </select>
        </label>

        {strings && (
          <div className="tuner-strings" role="group" aria-label="Strings">
            <button
              className="chip tuner-string"
              aria-pressed={locked === null}
              onClick={() => setLocked(null)}
              title="Pick the nearest string automatically"
            >
              Auto
            </button>
            {strings.map((m) => (
              <button
                key={m}
                className="chip tuner-string"
                aria-pressed={locked === m}
                aria-label={`Tune ${formatMidiLong(m, fmt)} string only`}
                data-current={hud.targetMidi === m && running ? 'true' : undefined}
                onClick={() => setLocked(locked === m ? null : m)}
              >
                {formatMidi(m, fmt)}
              </button>
            ))}
          </div>
        )}

        <TunerMeter store={store} reading={reading} format={fmt} />
        <PitchTrail store={store} toleranceCents={TUNER_IN_TUNE_CENTS} scoreKey="the steadied reading" />

        <div className="actions center">
          {running ? (
            <button className="button" onClick={() => session.stop('user')}>
              Stop microphone
            </button>
          ) : (
            <button className="button primary" onClick={() => void start()} disabled={starting}>
              {starting ? 'Starting…' : '🎤 Start tuning'}
            </button>
          )}
        </div>

        <div className="banners">
          {message && <p className="banner">{message}</p>}
          {running && hud.clipping && <p className="banner">⚠ Your mic is clipping. Move the instrument back a little or play softer.</p>}
          {running && hud.humHz.length > 0 && <p className="banner info">Ignoring electrical hum at {hud.humHz.join(', ')} Hz.</p>}
          {running && processing && processing.length > 0 && (
            <p className="banner">⚠ Your browser kept voice processing on ({processing.join(', ')}). Sustained notes may cut out.</p>
          )}
        </div>
      </section>

      <section className="card" aria-labelledby="tuner-settings-heading">
        <h2 id="tuner-settings-heading">Settings</h2>
        <p className="muted small">
          Tuning to A4 = {a4Hz} Hz{a4Hz === 440 ? ' (standard)' : ''}. Change it in <a href="#/settings">Settings</a>. Range: E1 (low
          bass E) to C7.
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
    </div>
  );
}
