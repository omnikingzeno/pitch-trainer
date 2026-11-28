import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DspFrame, HopSize } from '../audio/dspCore';
import {
  MicSession,
  listInputDevices,
  type InputDevice,
  type MicSessionInfo,
  type MicStopReason,
  type ProcessingFlagState,
} from '../audio/micSession';
import { NoiseFloorTracker, VoicingGate } from '../audio/noiseTracker';
import {
  DEFAULT_CAPTURE_SECONDS,
  buildCaptureMetadata,
  captureFileStem,
  downloadBlob,
  encodeWavFloat32,
  type CaptureMetadata,
} from '../audio/debugCapture';
import { createTelemetryStore } from '../state/telemetryStore';
import { APP_VERSION } from '../version';
import { LiveReadout, type LiveGateState } from './LiveReadout';
import { MicDevicePicker } from './MicDevicePicker';

type Status = 'idle' | 'starting' | 'running' | 'error';

interface CaptureResult {
  samples: Float32Array;
  sampleRate: number;
  startFrame: number;
  telemetry: DspFrame[];
  info: MicSessionInfo;
  devices: { kind: MediaDeviceKind; label: string }[];
  noiseFloorRms: number;
  noiseFloorSamples: number;
  stem: string;
  wavUrl: string;
}

const STOP_MESSAGES: Record<MicStopReason, string | null> = {
  user: null,
  hidden: 'Microphone stopped because the tab went to the background.',
  'track-ended': 'The microphone was disconnected or taken by another app.',
  error: 'The microphone stopped unexpectedly.',
};

export function DebugCapturePage() {
  const store = useMemo(() => createTelemetryStore(), []);
  const tracker = useMemo(() => new NoiseFloorTracker(), []);
  const voicing = useMemo(() => new VoicingGate(), []);
  const gate = useRef<LiveGateState>({ voiced: false, noiseFloorRms: 0, gateOn: tracker.gateOn });

  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [hopSize, setHopSize] = useState<HopSize>(512);
  const [diagnosticTap, setDiagnosticTap] = useState(false);
  const [info, setInfo] = useState<MicSessionInfo | null>(null);

  const [captureProgress, setCaptureProgress] = useState<number | null>(null);
  const [capture, setCapture] = useState<CaptureResult | null>(null);
  const [donate, setDonate] = useState(false);
  const [includeLabels, setIncludeLabels] = useState(true);
  const [notes, setNotes] = useState('');

  const session = useMemo(
    () =>
      new MicSession({
        onFrame: (frame) => {
          store.push(frame);
          tracker.update(frame);
          const voiced = voicing.update(frame, tracker.gateOn);
          gate.current = { voiced, noiseFloorRms: tracker.noiseFloorRms, gateOn: tracker.gateOn };
        },
        onCaptureProgress: (fraction) => setCaptureProgress(fraction),
        onStop: (reason) => {
          setStatus('idle');
          setInfo(null);
          setCaptureProgress(null);
          store.stopRecording();
          setMessage(STOP_MESSAGES[reason]);
        },
      }),
    [store, tracker, voicing],
  );

  useEffect(() => () => session.stop('user'), [session]);

  const refreshDevices = useCallback(async () => {
    try {
      setDevices(await listInputDevices());
    } catch {
      /* enumerateDevices unavailable */
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
  }, [refreshDevices]);

  useEffect(() => () => {
    if (capture) URL.revokeObjectURL(capture.wavUrl);
  }, [capture]);

  const start = async (id = deviceId) => {
    setStatus('starting');
    setMessage(null);
    store.reset();
    tracker.reset();
    voicing.reset();
    try {
      const sessionInfo = await session.start({ deviceId: id || undefined, hopSize, diagnosticTap });
      setInfo(sessionInfo);
      setStatus('running');
      void refreshDevices(); // labels become available after permission
      // outputLatency often settles a moment after start.
      setTimeout(() => setInfo(session.refreshLatency()), 1000);
    } catch (err) {
      setStatus('error');
      setMessage(describeMicError(err));
    }
  };

  const stop = () => session.stop('user');

  const changeDevice = (id: string) => {
    setDeviceId(id);
    if (session.isRunning) void start(id);
  };

  const changeHop = (h: HopSize) => {
    setHopSize(h);
    session.setHopSize(h);
    setInfo(session.sessionInfo);
  };

  const changeDiagnostic = (enabled: boolean) => {
    setDiagnosticTap(enabled);
    session.setDiagnosticTap(enabled);
  };

  const record = async () => {
    if (!session.isRunning) return;
    setCaptureProgress(0);
    setCapture(null);
    store.startRecording();
    try {
      const raw = await session.capture(DEFAULT_CAPTURE_SECONDS);
      const telemetry = store.stopRecording();
      const snapshot = session.refreshLatency();
      let allDevices: { kind: MediaDeviceKind; label: string }[] = [];
      try {
        allDevices = (await navigator.mediaDevices.enumerateDevices()).map((d) => ({ kind: d.kind, label: d.label }));
      } catch {
        /* ignore */
      }
      const wav = new Blob([encodeWavFloat32(raw.samples, raw.sampleRate)], { type: 'audio/wav' });
      setCapture({
        ...raw,
        telemetry,
        info: snapshot ?? info!,
        devices: allDevices,
        noiseFloorRms: tracker.noiseFloorRms,
        noiseFloorSamples: tracker.sampleCount,
        stem: captureFileStem(),
        wavUrl: URL.createObjectURL(wav),
      });
    } catch (err) {
      store.stopRecording();
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setCaptureProgress(null);
    }
  };

  const metadata: CaptureMetadata | null = useMemo(() => {
    if (!capture) return null;
    return buildCaptureMetadata({
      appVersion: APP_VERSION,
      donateAsCC0: donate,
      includeDeviceLabels: includeLabels,
      sampleRate: capture.sampleRate,
      baseLatencySec: capture.info.baseLatencySec,
      outputLatencySec: capture.info.outputLatencySec,
      audioSessionType: capture.info.audioSessionType,
      trackSettings: capture.info.trackSettings,
      processingFlags: capture.info.processingFlags,
      devices: capture.devices,
      selectedInputLabel: capture.info.trackLabel,
      windowSize: capture.info.windowSize,
      hopSize: capture.info.hopSize,
      noiseFloorRms: capture.noiseFloorRms,
      noiseFloorSamples: capture.noiseFloorSamples,
      samples: capture.samples,
      startFrame: capture.startFrame,
      telemetry: capture.telemetry,
      userNotes: notes,
    });
  }, [capture, donate, includeLabels, notes]);

  const downloadWav = () => {
    if (!capture) return;
    downloadBlob(new Blob([encodeWavFloat32(capture.samples, capture.sampleRate)], { type: 'audio/wav' }), `${capture.stem}.wav`);
  };

  const downloadJson = () => {
    if (!capture || !metadata) return;
    downloadBlob(new Blob([JSON.stringify(metadata, null, 2)], { type: 'application/json' }), `${capture.stem}.json`);
  };

  const running = status === 'running';
  const recording = captureProgress !== null;

  return (
    <main className="page">
      <header className="page-header">
        <a className="back-link" href={import.meta.env.BASE_URL}>
          ← Pitch Trainer
        </a>
        <h1>Debug Capture</h1>
        <p className="lede">
          Record {DEFAULT_CAPTURE_SECONDS} seconds of raw microphone audio plus a snapshot of how your device processes
          sound. These captures help us tune pitch detection for real phones and laptops.
        </p>
      </header>

      <section className="card notice" aria-labelledby="privacy-heading">
        <h2 id="privacy-heading">Privacy</h2>
        <p>
          Everything happens on this device. Nothing is uploaded. Files only leave your device if you download them and
          attach them to a GitHub issue yourself. Device names (for example “Alex’s AirPods”) can include personal
          information. You can leave them out below.
        </p>
      </section>

      <section className="card" aria-labelledby="mic-heading">
        <h2 id="mic-heading">1 · Microphone</h2>
        <div className="controls">
          <MicDevicePicker devices={devices} value={deviceId} onChange={changeDevice} disabled={status === 'starting'} />
          <label className="field">
            <span className="field-label">Hop size</span>
            <select value={hopSize} onChange={(e) => changeHop(Number(e.target.value) as HopSize)}>
              <option value={512}>512 (≈94 frames/s)</option>
              <option value={1024}>1024 (≈47 frames/s, low-end fallback)</option>
            </select>
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={diagnosticTap} onChange={(e) => changeDiagnostic(e.target.checked)} />
            <span>
              High-band probe <small>(say “test”: near-zero ratio during the “s” suggests a Bluetooth headset mic)</small>
            </span>
          </label>
        </div>
        <div className="actions">
          {running ? (
            <button className="button" onClick={stop} disabled={recording}>
              Stop microphone
            </button>
          ) : (
            <button className="button primary" onClick={() => void start()} disabled={status === 'starting'}>
              {status === 'starting' ? 'Starting…' : 'Start microphone'}
            </button>
          )}
        </div>
        {message && (
          <p className="banner" role="status">
            {message}
          </p>
        )}
        {info && <EnvironmentTable info={info} />}
      </section>

      <section className="card" aria-labelledby="live-heading">
        <h2 id="live-heading">2 · Live telemetry</h2>
        {running ? (
          <LiveReadout store={store} gate={gate} />
        ) : (
          <p className="muted">Start the microphone to see live pitch, level and clipping readings.</p>
        )}
      </section>

      <section className="card" aria-labelledby="capture-heading">
        <h2 id="capture-heading">3 · Record a {DEFAULT_CAPTURE_SECONDS}-second clip</h2>
        <p className="muted">
          Suggested: 1 s of silence, then sing one steady “ah” for the rest of the clip. Also useful: low notes, a quiet
          voice, a fan running, or Bluetooth headphones.
        </p>
        <div className="actions">
          <button className="button primary" onClick={() => void record()} disabled={!running || recording}>
            {recording ? `Recording… ${Math.round((captureProgress ?? 0) * 100)}%` : `Record ${DEFAULT_CAPTURE_SECONDS} s`}
          </button>
        </div>
        {recording && (
          <progress className="progress" max={1} value={captureProgress ?? 0} aria-label="Recording progress" />
        )}

        {capture && metadata && (
          <div className="capture-result">
            <audio controls src={capture.wavUrl} />
            <dl className="stats compact">
              <div className="stat">
                <dt>Duration</dt>
                <dd>{metadata.capture.durationSec.toFixed(2)} s</dd>
              </div>
              <div className="stat">
                <dt>Raw peak</dt>
                <dd>{metadata.capture.rawPeak.toFixed(3)}</dd>
              </div>
              <div className="stat">
                <dt>Samples ≥ 0.95</dt>
                <dd>{metadata.capture.clippedSampleCount}</dd>
              </div>
              <div className="stat">
                <dt>Telemetry frames</dt>
                <dd>{metadata.telemetry.length}</dd>
              </div>
            </dl>

            <label className="field wide">
              <span className="field-label">Notes (device, headphones, room, what you sang)</span>
              <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={includeLabels} onChange={(e) => setIncludeLabels(e.target.checked)} />
              <span>Include device names in the JSON</span>
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={donate} onChange={(e) => setDonate(e.target.checked)} />
              <span>
                Donate this clip as a <strong>CC0</strong> test fixture{' '}
                <small>(public domain, so anyone may reuse it, including in the project’s test suite)</small>
              </span>
            </label>

            <div className="actions">
              <button className="button primary" onClick={downloadWav}>
                Download WAV
              </button>
              <button className="button" onClick={downloadJson}>
                Download JSON
              </button>
            </div>
            <p className="muted small">
              To share, attach both files to a new issue on the project’s GitHub repository.
            </p>
            <details>
              <summary>Preview JSON (without telemetry)</summary>
              <pre className="json">{JSON.stringify({ ...metadata, telemetry: `[${metadata.telemetry.length} frames]` }, null, 2)}</pre>
            </details>
          </div>
        )}
      </section>

      <footer className="page-footer">v{APP_VERSION} · Milestone 0 diagnostic</footer>
    </main>
  );
}

function EnvironmentTable({ info }: { info: MicSessionInfo }) {
  const ms = (s: number | null) => (s === null ? 'not reported' : `${(s * 1000).toFixed(1)} ms`);
  return (
    <dl className="stats compact env">
      <div className="stat">
        <dt>Sample rate</dt>
        <dd>{info.sampleRate} Hz</dd>
      </div>
      <div className="stat">
        <dt>Base latency</dt>
        <dd>{ms(info.baseLatencySec)}</dd>
      </div>
      <div className="stat">
        <dt>Output latency</dt>
        <dd>{ms(info.outputLatencySec)}</dd>
      </div>
      <div className="stat">
        <dt>audioSession</dt>
        <dd>{info.audioSessionType ?? 'unsupported'}</dd>
      </div>
      <FlagStat label="Echo cancellation" state={info.processingFlags.echoCancellation} />
      <FlagStat label="Noise suppression" state={info.processingFlags.noiseSuppression} />
      <FlagStat label="Auto gain" state={info.processingFlags.autoGainControl} />
      <div className="stat wide">
        <dt>Input</dt>
        <dd>{info.trackLabel || 'unnamed'}</dd>
      </div>
    </dl>
  );
}

function FlagStat({ label, state }: { label: string; state: ProcessingFlagState }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd data-flag={state}>{state === 'enabled' ? '⚠ enabled' : state}</dd>
    </div>
  );
}

function describeMicError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
      return 'Microphone permission was denied. Allow microphone access for this site in your browser settings, then try again.';
    case 'NotFoundError':
      return 'No microphone was found.';
    case 'NotReadableError':
      return 'The microphone is in use by another app or could not be opened.';
    case 'OverconstrainedError':
      return 'The selected microphone is no longer available. Choose “System default” and try again.';
    default:
      return `Could not start the microphone: ${err instanceof Error ? err.message : String(err)}`;
  }
}
