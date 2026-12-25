import { useEffect, useState } from 'react';
import { UpdatePrompt } from './components/UpdatePrompt';
import { ChordQuiz } from './modes/ChordQuiz';
import { EarQuiz } from './modes/EarQuiz';
import { MicCheck } from './modes/MicCheck';
import { NoteInKeyQuiz } from './modes/NoteInKeyQuiz';
import { PitchHold } from './modes/PitchHold';
import { RangeMode } from './modes/RangeMode';
import { SingAlong } from './modes/SingAlong';
import { SettingsPage } from './modes/SettingsPage';
import { TunerMode } from './modes/TunerMode';
import { formatMidi } from './audio/notation';
import { latestVocalRange, progressStore, totals, useProgress, type Tally } from './state/progressStore';
import { APP_VERSION } from './version';

type Route = 'home' | 'ear' | 'ear-key' | 'ear-chords' | 'hold' | 'tuner' | 'range' | 'sing' | 'check' | 'settings';

const ROUTES: Record<string, Route> = {
  '': 'home',
  '#/': 'home',
  '#/ear': 'ear',
  '#/ear/key': 'ear-key',
  '#/ear/chords': 'ear-chords',
  '#/hold': 'hold',
  '#/tuner': 'tuner',
  '#/range': 'range',
  '#/sing': 'sing',
  '#/check': 'check',
  '#/settings': 'settings',
};
const debugHref = `${import.meta.env.BASE_URL}debug/`;

function currentRoute(): Route {
  return ROUTES[window.location.hash] ?? 'home';
}

export function App() {
  const [route, setRoute] = useState<Route>(currentRoute);

  useEffect(() => {
    const onHash = () => {
      setRoute(currentRoute());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  return (
    <div className="app">
      <UpdatePrompt />
      <nav className="topnav" aria-label="Main">
        <a href="#/" className="brand" aria-current={route === 'home' ? 'page' : undefined}>
          Pitch Trainer
        </a>
        <div className="topnav-links">
          <a href="#/ear" aria-current={route.startsWith('ear') ? 'page' : undefined}>
            Ear Training
          </a>
          <a href="#/hold" aria-current={route === 'hold' ? 'page' : undefined}>
            Hold the Note
          </a>
          <a href="#/tuner" aria-current={route === 'tuner' ? 'page' : undefined}>
            Tuner
          </a>
          <a href="#/settings" aria-current={route === 'settings' ? 'page' : undefined} aria-label="Settings" title="Settings">
            ⚙
          </a>
        </div>
      </nav>
      <main className="page">
        {route === 'home' && <Home />}
        {route === 'ear' && <EarQuiz />}
        {route === 'ear-key' && <NoteInKeyQuiz />}
        {route === 'ear-chords' && <ChordQuiz />}
        {route === 'hold' && <PitchHold />}
        {route === 'tuner' && <TunerMode />}
        {route === 'range' && <RangeMode />}
        {route === 'sing' && <SingAlong />}
        {route === 'check' && <MicCheck />}
        {route === 'settings' && <SettingsPage />}
        <footer className="page-footer">
          v{APP_VERSION} · MIT licensed · <a href="#/check">Mic check</a> · <a href={debugHref}>Debug Capture</a>
          <br />
          Piano: Salamander Grand Piano by Alexander Holm (retuned by Markus Fiedler),{' '}
          <a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a>
        </footer>
      </main>
    </div>
  );
}

function Home() {
  return (
    <>
      <header className="page-header">
        <h1>Train your ear and your voice</h1>
        <p className="lede">
          Free and open source, and everything runs in your browser. No accounts, no servers, no uploads.
        </p>
      </header>

      <div className="mode-cards">
        <a className="card mode-card" href="#/ear">
          <span className="mode-card-icon" aria-hidden="true">
            🎹
          </span>
          <h2>Ear Training</h2>
          <p>
            Name intervals, scale degrees in a key, and chord qualities on a real piano. Start with a few easy ones and add more as
            you improve.
          </p>
          <span className="mode-card-cta">Start ear training →</span>
        </a>
        <a className="card mode-card" href="#/hold">
          <span className="mode-card-icon" aria-hidden="true">
            🎤
          </span>
          <h2>Hold the Note</h2>
          <p>Sing a target note and keep it steady. A live meter shows whether you’re flat, sharp or in tune.</p>
          <span className="mode-card-cta">Start singing →</span>
        </a>
        <a className="card mode-card" href="#/tuner">
          <span className="mode-card-icon" aria-hidden="true">
            🎸
          </span>
          <h2>Tuner</h2>
          <p>Tune a guitar, bass, ukulele, violin, viola or cello, or any instrument note by note.</p>
          <span className="mode-card-cta">Open the tuner →</span>
        </a>
        <a className="card mode-card" href="#/range">
          <span className="mode-card-icon" aria-hidden="true">
            📏
          </span>
          <h2>Vocal Range</h2>
          <p>Find the lowest and highest notes you can sing, and see how your range changes over time.</p>
          <span className="mode-card-cta">Find your range →</span>
        </a>
        <a className="card mode-card wide" href="#/sing">
          <span className="mode-card-icon" aria-hidden="true">
            🎶
          </span>
          <h2>Sing Along</h2>
          <p>Separate a song into voice and music, check it against your range, and move it to a key that suits you.</p>
          <span className="mode-card-cta">Pick a song →</span>
        </a>
      </div>

      <ProgressSummary />

      <section className="card accent">
        <h2>Help tune the pitch detector</h2>
        <p>
          Record a 5-second clip on the Debug Capture page to help us tune detection for real phones and laptops.
          Captures stay on your device unless you choose to share them.
        </p>
        <a className="button" href={debugHref}>
          Open Debug Capture
        </a>
      </section>
    </>
  );
}

function pct(t: Tally): string {
  return t.attempts ? `${Math.round((100 * t.correct) / t.attempts)}%` : '–';
}

function ProgressSummary() {
  const p = useProgress();
  const rows = [
    { label: 'Intervals', href: '#/ear', t: totals(p.intervals) },
    { label: 'Note in Key', href: '#/ear/key', t: totals(p.notesInKey) },
    { label: 'Chords', href: '#/ear/chords', t: totals(p.chords) },
  ];
  const bestHold = Math.max(0, ...Object.values(p.bestHoldMs));
  const range = latestVocalRange(p);
  const anything = rows.some((r) => r.t.attempts > 0) || bestHold > 0 || range !== null;
  return (
    <section className="card" aria-labelledby="progress-heading">
      <h2 id="progress-heading">Your progress</h2>
      {!anything ? (
        <p className="muted">Nothing yet. Your answers and best holds are saved on this device as you practise.</p>
      ) : (
        <>
          <dl className="progress-grid" data-testid="progress-summary">
            {rows.map((r) => (
              <div key={r.label} className="stat">
                <dt>
                  <a href={r.href}>{r.label}</a>
                </dt>
                <dd>
                  {pct(r.t)}
                  {r.t.attempts > 0 && (
                    <small className="muted">
                      {' '}
                      ({r.t.correct} / {r.t.attempts})
                    </small>
                  )}
                </dd>
              </div>
            ))}
            <div className="stat">
              <dt>
                <a href="#/hold">Longest hold</a>
              </dt>
              <dd>{bestHold ? `${(bestHold / 1000).toFixed(1)} s` : '–'}</dd>
            </div>
            <div className="stat">
              <dt>
                <a href="#/range">Vocal range</a>
              </dt>
              <dd>{range ? `${formatMidi(range.low, p.settings.general)}–${formatMidi(range.high, p.settings.general)}` : '–'}</dd>
            </div>
          </dl>
          <div className="actions">
            <button
              className="button"
              onClick={() => {
                if (window.confirm('Delete all saved answers, best holds and vocal ranges on this device? Your settings and Sing Along songs are kept.')) progressStore.reset();
              }}
            >
              Reset progress
            </button>
          </div>
        </>
      )}
      {!progressStore.persistent && (
        <p className="banner info">This browser is not letting the app save, so progress lasts only until you close the tab.</p>
      )}
    </section>
  );
}
