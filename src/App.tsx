import { useEffect, useState } from 'react';
import { EarQuiz } from './modes/EarQuiz';
import { PitchHold } from './modes/PitchHold';
import { APP_VERSION } from './version';

type Route = 'home' | 'ear' | 'hold';

const ROUTES: Record<string, Route> = { '': 'home', '#/': 'home', '#/ear': 'ear', '#/hold': 'hold' };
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
      <nav className="topnav" aria-label="Main">
        <a href="#/" className="brand" aria-current={route === 'home' ? 'page' : undefined}>
          Pitch Trainer
        </a>
        <div className="topnav-links">
          <a href="#/ear" aria-current={route === 'ear' ? 'page' : undefined}>
            Ear Training
          </a>
          <a href="#/hold" aria-current={route === 'hold' ? 'page' : undefined}>
            Hold the Note
          </a>
        </div>
      </nav>
      <main className="page">
        {route === 'home' && <Home />}
        {route === 'ear' && <EarQuiz />}
        {route === 'hold' && <PitchHold />}
        <footer className="page-footer">
          v{APP_VERSION} · MIT licensed · <a href={debugHref}>Debug Capture</a>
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
          <p>Hear two piano notes and name the interval. Start with a few easy ones and add more as you improve.</p>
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
      </div>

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
