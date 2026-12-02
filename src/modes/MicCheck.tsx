import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resumeAudio } from '../audio/audioContext';
import {
  analyzeSilence,
  analyzeSpeech,
  analyzeSustain,
  dbfs,
  findings,
  lockCooldownSec,
  type CalibrationReport,
  type Finding,
} from '../audio/calibrator';
import { MicSession, listInputDevices, type InputDevice, type MicSessionInfo } from '../audio/micSession';
import { MicDevicePicker } from '../components/MicDevicePicker';
import { progressStore, useProgress } from '../state/progressStore';

interface Step {
  id: 'quiet' | 'speech' | 'sing';
  seconds: number;
  prompt: string;
  /** For the sing step: switch to "stop" after this many seconds. */
  stopAt?: number;
}

const STEPS: readonly Step[] = [
  { id: 'quiet', seconds: 2, prompt: 'Stay quiet for a moment…' },
  { id: 'speech', seconds: 3, prompt: 'Say “test, test, test” in your normal voice' },
  { id: 'sing', seconds: 4.5, prompt: 'Sing a steady “ah” at a comfortable pitch', stopAt: 2.5 },
];

type Phase = { kind: 'idle' } | { kind: 'running'; step: number; elapsed: number } | { kind: 'done'; report: CalibrationReport } | { kind: 'error'; message: string };

const GRADE_SYMBOL: Record<Finding['grade'], string> = { good: '✓', ok: '●', poor: '⚠', unknown: '?' };
const GRADE_TEXT: Record<Finding['grade'], string> = { good: 'Good', ok: 'OK', poor: 'Check this', unknown: 'Not measured' };

export function MicCheck() {
  const progress = useProgress();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [info, setInfo] = useState<MicSessionInfo | null>(null);
  const levelRef = useRef<HTMLSpanElement>(null);
  const running = useRef(false);

  const session = useMemo(
    () =>
      new MicSession({
        onFrame: (frame) => {
          // Live level bar (direct DOM write: no React render per frame).
          const el = levelRef.current;
          if (el) el.style.width = `${Math.max(0, Math.min(100, ((dbfs(frame.rms) + 80) / 80) * 100))}%`;
        },
        onStop: (reason) => {
          if (running.current && reason !== 'user') {
            running.current = false;
            setPhase({ kind: 'error', message: 'The microphone stopped (tab hidden or device disconnected). Please run the check again.' });
          }
        },
      }),
    [],
  );

  useEffect(() => {
    void listInputDevices()
      .then(setDevices)
      .catch(() => setDevices([]));
    return () => {
      running.current = false;
      session.stop('user');
    };
  }, [session]);

  const run = useCallback(async () => {
    running.current = true;
    try {
      const ctx = await resumeAudio();
      setInfo(await session.start({ context: ctx, deviceId: deviceId || undefined }));
      void listInputDevices().then(setDevices);
      const recordings: Float32Array[] = [];
      let sampleRate = ctx.sampleRate;
      for (let i = 0; i < STEPS.length; i++) {
        const step = STEPS[i];
        const t0 = performance.now();
        setPhase({ kind: 'running', step: i, elapsed: 0 });
        const tick = setInterval(() => setPhase({ kind: 'running', step: i, elapsed: (performance.now() - t0) / 1000 }), 100);
        try {
          const raw = await session.capture(step.seconds);
          recordings.push(raw.samples);
          sampleRate = raw.sampleRate;
        } finally {
          clearInterval(tick);
        }
        if (!running.current) return;
      }
      session.stop('user');
      const silence = analyzeSilence(recordings[0], sampleRate);
      const report: CalibrationReport = {
        silence,
        speech: analyzeSpeech(recordings[1], sampleRate, silence.noiseRms),
        sustain: analyzeSustain(recordings[2], sampleRate, silence.noiseRms),
      };
      const sung = report.sustain.echoReason !== 'no-note';
      progressStore.update((p) => ({
        ...p,
        calibration: {
          at: new Date().toISOString(),
          noiseDbfs: Math.round(silence.noiseDbfs * 10) / 10,
          snrDb: sung ? Math.round(report.sustain.snrDb * 10) / 10 : null,
          peakDbfs: sung ? Math.round(report.sustain.peakDbfs * 10) / 10 : null,
          echoSec: report.sustain.echoSec === null ? null : Math.round(report.sustain.echoSec * 100) / 100,
          bandwidth: report.speech.bandwidth,
        },
      }));
      setPhase({ kind: 'done', report });
    } catch (err) {
      session.stop('user');
      setPhase({
        kind: 'error',
        message:
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Microphone permission was denied. Allow microphone access for this site, then try again.'
            : `The check could not run: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      running.current = false;
    }
  }, [deviceId, session]);

  const cancel = () => {
    running.current = false;
    session.stop('user');
    setPhase({ kind: 'idle' });
  };

  const processingOn = info ? Object.entries(info.processingFlags).filter(([, v]) => v === 'enabled').map(([k]) => k) : [];
  const saved = progress.calibration;

  return (
    <div className="mode">
      <header className="mode-header">
        <h1>Mic check</h1>
        <p className="lede">
          A 10-second check of your microphone and room: background noise, Bluetooth call mode, level and echo. The audio is
          analysed in your browser and thrown away; nothing is recorded or sent.
        </p>
      </header>

      <section className="card" aria-labelledby="check-heading">
        <h2 id="check-heading" className="visually-hidden">
          Check
        </h2>
        {phase.kind === 'running' ? (
          <RunningStep step={STEPS[phase.step]} index={phase.step} elapsed={phase.elapsed} levelRef={levelRef} onCancel={cancel} />
        ) : (
          <>
            <div className="controls">
              <MicDevicePicker devices={devices} value={deviceId} onChange={setDeviceId} />
            </div>
            <div className="actions">
              <button className="button primary" onClick={() => void run()}>
                {phase.kind === 'done' ? '↻ Check again' : '🎤 Start the check'}
              </button>
            </div>
            {phase.kind === 'error' && <p className="banner">{phase.message}</p>}
          </>
        )}
      </section>

      {phase.kind === 'done' && (
        <section className="card" aria-labelledby="results-heading">
          <h2 id="results-heading">Results</h2>
          <ul className="findings" data-testid="mic-check-results">
            {findings(phase.report).map((f) => (
              <li key={f.id} className="finding" data-grade={f.grade}>
                <span className="finding-symbol" aria-hidden="true">
                  {GRADE_SYMBOL[f.grade]}
                </span>
                <div>
                  <div className="finding-head">
                    <strong>{f.label}</strong> <span className="finding-value">{f.value}</span>{' '}
                    <span className="finding-grade">{GRADE_TEXT[f.grade]}</span>
                  </div>
                  <p className="finding-advice">{f.advice}</p>
                </div>
              </li>
            ))}
            {processingOn.length > 0 && (
              <li className="finding" data-grade="poor">
                <span className="finding-symbol" aria-hidden="true">
                  ⚠
                </span>
                <div>
                  <div className="finding-head">
                    <strong>Browser voice processing</strong> <span className="finding-value">{processingOn.join(', ')}</span>{' '}
                    <span className="finding-grade">{GRADE_TEXT.poor}</span>
                  </div>
                  <p className="finding-advice">The browser kept call-style processing on, which can cut sustained notes. Try another browser.</p>
                </div>
              </li>
            )}
          </ul>
          {phase.report.sustain.echoSec !== null && (
            <p className="muted small">
              Saved on this device: Hold the Note now waits {Math.round(lockCooldownSec(phase.report.sustain.echoSec) * 1000)} ms after a
              reference note before listening again.
            </p>
          )}
          <div className="actions">
            <a className="button" href="#/hold">
              Go to Hold the Note →
            </a>
          </div>
        </section>
      )}

      {phase.kind !== 'done' && saved && (
        <p className="muted small center" data-testid="last-check">
          Last check {new Date(saved.at).toLocaleString()}: noise {saved.noiseDbfs.toFixed(1)} dBFS
          {saved.snrDb !== null && `, voice ${saved.snrDb.toFixed(0)} dB above it`}
          {saved.echoSec !== null && `, echo ${saved.echoSec.toFixed(1)} s`}
          {saved.bandwidth === 'narrowband' && ', Bluetooth call mode suspected'}.
        </p>
      )}
    </div>
  );
}

function RunningStep({
  step,
  index,
  elapsed,
  levelRef,
  onCancel,
}: {
  step: Step;
  index: number;
  elapsed: number;
  levelRef: React.RefObject<HTMLSpanElement | null>;
  onCancel: () => void;
}) {
  const stopNow = step.stopAt !== undefined && elapsed >= step.stopAt;
  const fraction = Math.min(1, elapsed / step.seconds);
  return (
    <div className="check-step" data-testid="check-step" data-step={step.id}>
      <p className="muted small">
        Step {index + 1} of {STEPS.length}
      </p>
      <p className="check-prompt" role="status" aria-live="assertive">
        {stopNow ? 'Stop now and stay quiet…' : step.prompt}
      </p>
      <div className="check-progress" aria-hidden="true">
        <span style={{ width: `${fraction * 100}%` }} data-stop={stopNow || undefined} />
        {step.stopAt !== undefined && <i style={{ left: `${(step.stopAt / step.seconds) * 100}%` }} />}
      </div>
      <div className="check-level" aria-hidden="true">
        <span>Mic level</span>
        <span className="bar wide">
          <span ref={levelRef} className="bar-fill" />
        </span>
      </div>
      <div className="actions center">
        <button className="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
