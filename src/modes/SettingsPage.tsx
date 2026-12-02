import { useRef } from 'react';
import { resumeAudio } from '../audio/audioContext';
import { PianoPlayer } from '../audio/audioPlayer';
import { NOTATIONS, formatMidi, pitchClassName, type Notation } from '../audio/notation';
import { A4_MAX_HZ, A4_MIN_HZ, progressStore, useProgress, withSettings, type Settings } from '../state/progressStore';

const PREVIEW = [60, 62, 64, 65, 67, 69, 71, 72]; // C4 major scale

export function SettingsPage() {
  const progress = useProgress();
  const g = progress.settings.general;
  const piano = useRef<PianoPlayer | null>(null);
  const set = (patch: Partial<Settings['general']>) => progressStore.update((p) => withSettings(p, 'general', patch));

  const playA4 = async () => {
    const ctx = await resumeAudio();
    piano.current ??= new PianoPlayer(ctx);
    await piano.current.ready;
    piano.current.stopAll();
    piano.current.setConcertPitch(g.a4Hz);
    piano.current.playTogether([69], piano.current.now(), 1.5);
  };

  return (
    <div className="mode">
      <header className="mode-header">
        <h1>Settings</h1>
        <p className="lede">Saved on this device and used by every mode.</p>
      </header>

      <section className="card" aria-labelledby="notation-heading">
        <h2 id="notation-heading">Note names</h2>
        <fieldset className="radio-list">
          <legend className="visually-hidden">Notation</legend>
          {NOTATIONS.map((n) => (
            <label key={n.id} className="radio">
              <input type="radio" name="notation" value={n.id} checked={g.notation === n.id} onChange={() => set({ notation: n.id as Notation })} />
              <span>
                {n.label} <small className="muted">({n.example})</small>
              </span>
            </label>
          ))}
        </fieldset>
        {g.notation === 'sargam' && (
          <label className="field">
            <span className="field-label">Sa is</span>
            <select value={g.saPc} onChange={(e) => set({ saPc: Number(e.target.value) })}>
              {Array.from({ length: 12 }, (_, p) => (
                <option key={p} value={p}>
                  {pitchClassName(p, 'western')}
                </option>
              ))}
            </select>
          </label>
        )}
        <p className="muted small" data-testid="notation-preview">
          Preview: {PREVIEW.map((m) => formatMidi(m, g)).join(' ')}
          {g.notation === 'sargam' && ' (dots mark the lower and upper octaves)'}
        </p>
        <p className="muted small">
          Note in Key always names scale degrees relative to the key: movable do (Do Re Mi) or sargam with Sa on the tonic.
        </p>
      </section>

      <section className="card" aria-labelledby="tuning-heading">
        <h2 id="tuning-heading">Concert pitch</h2>
        <div className="controls">
          <label className="field">
            <span className="field-label">A4 = {g.a4Hz} Hz</span>
            <input
              type="range"
              min={A4_MIN_HZ}
              max={A4_MAX_HZ}
              step={1}
              value={g.a4Hz}
              onChange={(e) => set({ a4Hz: Number(e.target.value) })}
              aria-valuetext={`${g.a4Hz} hertz`}
            />
          </label>
        </div>
        <div className="actions">
          <button className="button" onClick={() => void playA4()}>
            ▶ Play A4
          </button>
          <button className="button" onClick={() => set({ a4Hz: 440 })} disabled={g.a4Hz === 440}>
            Reset to 440 Hz
          </button>
        </div>
        <p className="muted small">
          Retunes the piano, the Hold the Note targets and the meter. Use it to match a piano or band tuned to 442 Hz, or
          baroque-ish 430 Hz.
        </p>
      </section>

      <section className="card" aria-labelledby="tools-heading">
        <h2 id="tools-heading">Tools</h2>
        <ul className="link-list">
          <li>
            <a href="#/check">Mic check</a>: noise, Bluetooth call mode, level and echo (10 s).
          </li>
          <li>
            <a href={`${import.meta.env.BASE_URL}debug/`}>Debug Capture</a>: record a clip to help tune the pitch detector.
          </li>
        </ul>
      </section>
    </div>
  );
}
