import { APP_VERSION } from './version';

const debugHref = `${import.meta.env.BASE_URL}debug/`;

export function App() {
  return (
    <main className="page">
      <header className="page-header">
        <h1>Pitch Trainer</h1>
        <p className="lede">
          A free, open-source ear and voice trainer that runs entirely in your browser. No accounts, no servers, no
          uploads.
        </p>
      </header>

      <section className="card">
        <h2>Coming next</h2>
        <ul className="roadmap">
          <li>
            <strong>Ear Training:</strong> identify intervals played on piano, then notes in a key and chord qualities.
          </li>
          <li>
            <strong>Hold the Note:</strong> sing and sustain a target note with a live, color-blind-friendly tuning
            meter.
          </li>
        </ul>
      </section>

      <section className="card accent">
        <h2>Help tune the pitch detector</h2>
        <p>
          The Debug Capture page records a 5-second clip from your microphone together with how your browser and
          device process audio. Captures stay on your device unless you choose to attach them to a GitHub issue.
        </p>
        <a className="button primary" href={debugHref}>
          Open Debug Capture
        </a>
      </section>

      <footer className="page-footer">v{APP_VERSION} · MIT licensed</footer>
    </main>
  );
}
