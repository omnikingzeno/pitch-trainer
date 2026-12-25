import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAudioContext, resumeAudio } from '../audio/audioContext';
import { DroneSynth, PianoPlayer, intoPianoRange } from '../audio/audioPlayer';
import { lockCooldownSec } from '../audio/calibrator';
import { MicSession, computeUnlockTimeSec, listInputDevices, type InputDevice, type MicSessionInfo } from '../audio/micSession';
import { PitchPipeline } from '../audio/pitchPipeline';
import { formatMidi, formatMidiLong } from '../audio/notation';
import { hzToAbsCents, midiToHz, noteNameToMidi, VOICE_RANGE_HIGH_MIDI, VOICE_RANGE_LOW_MIDI } from '../audio/pitchMath';
import { VOICE_TYPES, isVoiceType, practiceNotes } from '../audio/vocalRange';
import { HoldScorer, TOLERANCE_CENTS, type PitchStatus, type ToleranceTier } from '../audio/scoringEngine';
import { MicDevicePicker } from '../components/MicDevicePicker';
import { PitchMeter } from '../components/PitchMeter';
import { PitchTrail } from '../components/PitchTrail';
import { createPitchStore } from '../state/pitchStore';
import { holdKey, latestVocalRange, progressStore, useProgress, withBestHold, withSettings, type Settings } from '../state/progressStore';

/** Saved `voiceType` meaning "use my measured vocal range". */
const MY_RANGE = 'mine';
const TOLERANCE_LABEL: Record<ToleranceTier, string> = { beginner: 'Beginner', standard: 'Standard', pro: 'Pro' };

interface Hud {
  status: PitchStatus;
  holdMs: number;
  bestMs: number;
  clipping: boolean;
  droneBleed: boolean;
  humHz: number[];
  locked: boolean;
}

const EMPTY_HUD: Hud = { status: 'silent', holdMs: 0, bestMs: 0, clipping: false, droneBleed: false, humHz: [], locked: false };

interface NoteRange {
  low: number;
  high: number;
}

function randomNoteIn(range: NoteRange, avoid?: number): number {
  const { low, high } = practiceNotes(range.low, range.high);
  let m = low + Math.floor(Math.random() * (high - low + 1));
  if (m === avoid && low < high) m = m + 1 <= high ? m + 1 : m - 1;
  return m;
}

/** A3, moved into the comfortable part of the singer's own range if it is known. */
function firstTarget(range: NoteRange | null): number {
  const a3 = noteNameToMidi('A3');
  if (!range) return a3;
  const { low, high } = practiceNotes(range.low, range.high);
  return Math.max(low, Math.min(high, a3));
}

export function PitchHold() {
  const progress = useProgress();
  const saved = progress.settings.hold;
  const { notation, saPc, a4Hz } = progress.settings.general;
  const fmt = { notation, saPc };
  const myRange = latestVocalRange(progress);
  const useMine = saved.voiceType === MY_RANGE && myRange !== null;
  const voiceType = useMine ? MY_RANGE : isVoiceType(saved.voiceType) ? saved.voiceType : 'baritone';
  const noteRange: NoteRange =
    voiceType === MY_RANGE
      ? myRange!
      : { low: noteNameToMidi(VOICE_TYPES[voiceType].low), high: noteNameToMidi(VOICE_TYPES[voiceType].high) };
  const { tolerance, octaveAgnostic, strict } = saved;
  const [target, setTarget] = useState(() => firstTarget(useMine ? myRange : null));
  const [headphones, setHeadphones] = useState(false);
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [info, setInfo] = useState<MicSessionInfo | null>(null);
  const [hud, setHud] = useState<Hud>(EMPTY_HUD);

  const store = useMemo(() => createPitchStore(), []);
  // Target, tolerance and modes are applied by the configure effect below.
  const scorer = useMemo(() => new HoldScorer({ targetAbsCents: 0 }), []);
  const pipeline = useRef<PitchPipeline | null>(null);
  const piano = useRef<PianoPlayer | null>(null);
  const drone = useRef<DroneSynth | null>(null);

  // Personal bests are kept per tolerance tier (and strict mode). Saved when a
  // hold ends, the mic stops, or the scoring rules change; never every frame.
  const bestKey = holdKey(tolerance, strict);
  const bestKeyRef = useRef(bestKey);
  bestKeyRef.current = bestKey;
  const saveBest = useCallback(() => {
    const ms = Math.floor((store.latest?.score.bestHoldMs ?? 0) / 100) * 100;
    if (ms > 0) progressStore.update((p) => withBestHold(p, bestKeyRef.current, ms));
  }, [store]);
  const setHold = (patch: Partial<Settings['hold']>) => {
    if (patch.tolerance !== undefined || patch.strict !== undefined) {
      saveBest();
      scorer.resetBest();
      store.reset();
    }
    progressStore.update((p) => withSettings(p, 'hold', patch));
  };

  const session = useMemo(
    () =>
      new MicSession({
        onFrame: (frame) => {
          const p = pipeline.current;
          if (!p) return;
          const output = p.process(frame);
          const score = scorer.update(output.pitch);
          store.push({ output, score });
        },
        onStop: (reason) => {
          saveBest();
          setRunning(false);
          drone.current?.stop();
          if (reason === 'hidden') setMessage('Microphone stopped because the tab went to the background.');
          else if (reason === 'track-ended') setMessage('The microphone was disconnected or taken by another app.');
        },
      }),
    [saveBest, scorer, store],
  );

  // Coarse ~10 Hz HUD refresh (React never sees per-frame telemetry).
  useEffect(() => {
    const id = setInterval(() => {
      const snap = store.latest;
      if (!snap) return;
      if (snap.score.bestHoldMs > 0 && snap.score.holdMs < snap.score.bestHoldMs) saveBest();
      const next: Hud = {
        status: snap.score.status,
        holdMs: Math.floor(snap.score.holdMs / 100) * 100,
        bestMs: Math.floor(snap.score.bestHoldMs / 100) * 100,
        clipping: snap.output.frame.timestampMs - store.lastClipMs < 1500,
        droneBleed: snap.output.droneBleedDetected,
        humHz: pipeline.current?.hum.cachedBucketsHz ?? [],
        locked: snap.output.suppressedBy === 'lock',
      };
      setHud((h) =>
        h.status === next.status &&
        h.holdMs === next.holdMs &&
        h.bestMs === next.bestMs &&
        h.clipping === next.clipping &&
        h.droneBleed === next.droneBleed &&
        h.locked === next.locked &&
        h.humHz.length === next.humHz.length
          ? h
          : next,
      );
    }, 100);
    return () => clearInterval(id);
  }, [saveBest, store]);

  const refreshDevices = useCallback(async () => setDevices(await listInputDevices().catch(() => [])), []);
  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  // Stop the mic (so Bluetooth returns to A2DP) and drone when leaving Mode 2.
  useEffect(
    () => () => {
      saveBest();
      session.stop('user');
      drone.current?.dispose();
      drone.current = null;
    },
    [saveBest, session],
  );

  const targetHz = midiToHz(target, a4Hz);

  useEffect(() => {
    scorer.configure({ targetAbsCents: hzToAbsCents(targetHz), tolerance, octaveAgnostic, strict });
  }, [scorer, targetHz, tolerance, octaveAgnostic, strict]);

  useEffect(() => {
    const p = pipeline.current;
    if (headphones && running) {
      drone.current ??= new DroneSynth(getAudioContext());
      drone.current.start(targetHz);
      p?.setDrone(targetHz);
    } else {
      drone.current?.stop();
      p?.setDrone(null);
    }
  }, [headphones, running, targetHz]);

  const start = async (id = deviceId) => {
    setStarting(true);
    setMessage(null);
    try {
      const ctx = await resumeAudio();
      pipeline.current = new PitchPipeline({ sampleRate: ctx.sampleRate });
      store.reset();
      scorer.resetStreak();
      const sessionInfo = await session.start({ context: ctx, deviceId: id || undefined });
      setInfo(sessionInfo);
      setRunning(true);
      void refreshDevices();
    } catch (err) {
      setMessage(err instanceof DOMException && err.name === 'NotAllowedError'
        ? 'Microphone permission was denied. Allow microphone access for this site, then try again.'
        : `Could not start the microphone: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStarting(false);
    }
  };

  const playReference = async () => {
    const ctx = await resumeAudio();
    piano.current ??= new PianoPlayer(ctx);
    await piano.current.ready;
    piano.current.setConcertPitch(a4Hz);
    const refMidi = intoPianoRange(target);
    const played = piano.current.playTogether([refMidi], piano.current.now(), 1.4);
    // Ignore the mic while the reference (plus output latency and room tail) is audible.
    pipeline.current?.setPlaybackLock(
      computeUnlockTimeSec({
        scheduledEndSec: played.endSec,
        outputLatencySec: ctx.outputLatency,
        baseLatencySec: ctx.baseLatency,
        // Rooms with a long echo (measured by Mic check) get a longer quiet period.
        cooldownSec: lockCooldownSec(progress.calibration?.echoSec),
      }),
    );
    scorer.resetStreak();
  };

  const changeTarget = (m: number) => {
    saveBest();
    setTarget(Math.max(VOICE_RANGE_LOW_MIDI, Math.min(VOICE_RANGE_HIGH_MIDI, m)));
    scorer.resetBest();
  };

  const personalBestMs = Math.max(progress.bestHoldMs[bestKey] ?? 0, hud.bestMs);

  const refIsShifted = intoPianoRange(target) !== target;

  return (
    <div className="mode">
      <header className="mode-header">
        <h1>Hold the Note</h1>
        <p className="lede">Sing the target note and hold it steady for as long as you can.</p>
      </header>

      <section className="card target-card" aria-labelledby="target-heading">
        <h2 id="target-heading" className="visually-hidden">
          Target
        </h2>
        <div className="target-row">
          <button className="button icon" onClick={() => changeTarget(target - 1)} aria-label="Lower target by a semitone">
            −
          </button>
          <div className="target-note">
            <span className="target-name" data-testid="target-note" aria-label={formatMidiLong(target, fmt)}>
              {formatMidi(target, fmt)}
            </span>
            <span className="target-hz">
              {targetHz.toFixed(1)} Hz{a4Hz !== 440 && <> · A4 = {a4Hz}</>}
            </span>
          </div>
          <button className="button icon" onClick={() => changeTarget(target + 1)} aria-label="Raise target by a semitone">
            +
          </button>
        </div>
        <div className="actions center">
          <button className="button" onClick={() => void playReference()}>
            ▶ Play reference
          </button>
          <button className="button" onClick={() => changeTarget(randomNoteIn(noteRange, target))}>
            New note
          </button>
        </div>
        {refIsShifted && (
          <p className="muted small center">
            The piano reference plays {formatMidi(intoPianoRange(target), fmt)} (same note, nearest piano octave).
          </p>
        )}
      </section>

      <section className="card" aria-labelledby="meter-heading">
        <h2 id="meter-heading" className="visually-hidden">
          Tuning meter
        </h2>
        <PitchMeter store={store} toleranceCents={TOLERANCE_CENTS[tolerance]} format={fmt} a4Hz={a4Hz} />
        <PitchTrail store={store} toleranceCents={TOLERANCE_CENTS[tolerance]} />
        <div className="hud">
          <div className="hud-timer">
            <span className="hud-value" data-testid="hold-seconds">
              {(hud.holdMs / 1000).toFixed(1)}
            </span>
            <span className="hud-unit">s held</span>
          </div>
          <div className="hud-best">
            This note: <strong data-testid="best-seconds">{(hud.bestMs / 1000).toFixed(1)} s</strong>
            <br />
            Personal best ({TOLERANCE_LABEL[tolerance]}
            {strict ? ', strict' : ''}): <strong data-testid="personal-best">{(personalBestMs / 1000).toFixed(1)} s</strong>
          </div>
        </div>
        <div className="actions center">
          {running ? (
            <button className="button" onClick={() => session.stop('user')}>
              Stop microphone
            </button>
          ) : (
            <button className="button primary" onClick={() => void start()} disabled={starting}>
              {starting ? 'Starting…' : '🎤 Start singing'}
            </button>
          )}
        </div>
        <Banners hud={hud} running={running} info={info} message={message} />
      </section>

      <section className="card" aria-labelledby="settings-heading">
        <h2 id="settings-heading">Settings</h2>
        <p className="muted small">
          Notes cutting out or reading wrong? Run the <a href="#/check">Mic check</a> (10 seconds). Targets too high or too
          low? <a href="#/range">Find your vocal range</a>.
        </p>
        <div className="controls">
          <label className="field">
            <span className="field-label">Voice type (for “New note”)</span>
            <select value={voiceType} onChange={(e) => setHold({ voiceType: e.target.value })}>
              {myRange && (
                <option value={MY_RANGE}>
                  My range ({formatMidi(myRange.low, fmt)}–{formatMidi(myRange.high, fmt)})
                </option>
              )}
              {Object.entries(VOICE_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label} ({v.low}–{v.high})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Tolerance</span>
            <select value={tolerance} onChange={(e) => setHold({ tolerance: e.target.value as ToleranceTier })}>
              <option value="beginner">Beginner (±30¢)</option>
              <option value="standard">Standard (±20¢)</option>
              <option value="pro">Pro (±10¢)</option>
            </select>
          </label>
          <MicDevicePicker
            devices={devices}
            value={deviceId}
            onChange={(id) => {
              setDeviceId(id);
              if (running) void start(id);
            }}
          />
          <label className="checkbox">
            <input type="checkbox" checked={octaveAgnostic} onChange={(e) => setHold({ octaveAgnostic: e.target.checked })} />
            <span>
              Any octave counts <small>(sing the same note in your own register)</small>
            </span>
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={headphones} onChange={(e) => setHeadphones(e.target.checked)} />
            <span>
              Using headphones <small>(play a continuous drone on the target while you sing)</small>
            </span>
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={strict} onChange={(e) => setHold({ strict: e.target.checked })} />
            <span>
              Strict instantaneous pitch <small>(score every wobble, vibrato included)</small>
            </span>
          </label>
        </div>
      </section>
    </div>
  );
}

function Banners({ hud, running, info, message }: { hud: Hud; running: boolean; info: MicSessionInfo | null; message: string | null }) {
  const flags = info?.processingFlags;
  const processing = flags && Object.entries(flags).filter(([, v]) => v === 'enabled').map(([k]) => k);
  return (
    <div className="banners">
      {message && <p className="banner">{message}</p>}
      {running && hud.clipping && <p className="banner">⚠ Your mic is clipping. Move back a little or sing a bit softer.</p>}
      {running && hud.droneBleed && (
        <p className="banner">⚠ Hearing the drone through your mic. Use headphones when practising with a drone.</p>
      )}
      {running && hud.humHz.length > 0 && (
        <p className="banner info">Ignoring electrical hum at {hud.humHz.join(', ')} Hz.</p>
      )}
      {running && hud.locked && <p className="banner info">Listening paused while the reference plays…</p>}
      {running && processing && processing.length > 0 && (
        <p className="banner">⚠ Your browser kept voice processing on ({processing.join(', ')}). Sustained notes may cut out.</p>
      )}
    </div>
  );
}
