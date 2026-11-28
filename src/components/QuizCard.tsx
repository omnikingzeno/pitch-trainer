import type { ReactNode } from 'react';
import type { QuizPhase } from '../modes/useQuiz';
import type { Tally } from '../state/progressStore';

export interface QuizChoice {
  id: string;
  short: string;
  name: string;
}

interface QuizCardProps {
  phase: QuizPhase;
  choices: readonly QuizChoice[];
  correctId: string | null;
  answer: string | null;
  startDisabled?: boolean;
  startHint?: string;
  feedback: ReactNode;
  error: string | null;
  session: Tally;
  onStart: () => void;
  onReplay: () => void;
  onChoose: (id: string) => void;
  /** After answering, tapping a choice plays it for comparison. */
  onHear: (id: string) => void;
}

export function QuizCard(p: QuizCardProps) {
  const correct = p.answer !== null && p.answer === p.correctId;
  return (
    <section className="card quiz-card" aria-labelledby="quiz-heading">
      <h2 id="quiz-heading" className="visually-hidden">
        Question
      </h2>
      {p.phase === 'idle' ? (
        <div className="actions center column">
          <button className="button primary" onClick={p.onStart} disabled={p.startDisabled}>
            ▶ Start
          </button>
          {p.startDisabled && p.startHint && <p className="muted small">{p.startHint}</p>}
        </div>
      ) : (
        <>
          <div className="actions center">
            <button className="button" onClick={p.onReplay} disabled={p.phase === 'loading'}>
              {p.phase === 'loading' ? 'Loading piano…' : '↻ Replay'}
            </button>
            {p.phase === 'answered' && (
              <button className="button primary" onClick={p.onStart}>
                Next →
              </button>
            )}
          </div>
          <div className="answers" role="group" aria-label="Your answer">
            {p.choices.map((c) => {
              const state =
                p.phase !== 'answered' ? undefined : c.id === p.correctId ? 'correct' : c.id === p.answer ? 'wrong' : undefined;
              return (
                <button
                  key={c.id}
                  className="answer"
                  data-state={state}
                  onClick={() => (p.phase === 'answered' ? p.onHear(c.id) : p.onChoose(c.id))}
                  disabled={p.phase === 'loading'}
                >
                  <span className="answer-short">{c.short}</span>
                  <span className="answer-name">{c.name}</span>
                  {state === 'correct' && <span className="answer-mark">✓ correct</span>}
                  {state === 'wrong' && <span className="answer-mark">✗ your answer</span>}
                </button>
              );
            })}
          </div>
          {p.phase === 'answered' && (
            <p className="feedback" role="status" data-correct={correct}>
              {correct ? '✓ Correct! ' : '✗ Not quite. '}
              {p.feedback} <span className="muted">Tap any answer to hear it.</span>
            </p>
          )}
        </>
      )}
      {p.error && <p className="banner">{p.error}</p>}
      {p.session.attempts > 0 && (
        <p className="score center" data-testid="quiz-score">
          {p.session.correct} / {p.session.attempts} correct
        </p>
      )}
    </section>
  );
}

export interface StatsRow {
  id: string;
  label: string;
  tally: Tally | undefined;
}

/** Saved (all-time) accuracy per item, weakest first among practised items. */
export function StatsTable({ caption, rows }: { caption: string; rows: readonly StatsRow[] }) {
  const practised = rows.filter((r) => r.tally && r.tally.attempts > 0);
  if (practised.length === 0) return null;
  return (
    <table className="stats-table" data-testid="saved-stats">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Item</th>
          <th scope="col">Correct</th>
          <th scope="col">Accuracy</th>
        </tr>
      </thead>
      <tbody>
        {practised.map((r) => {
          const t = r.tally!;
          const pct = Math.round((100 * t.correct) / t.attempts);
          return (
            <tr key={r.id}>
              <th scope="row">{r.label}</th>
              <td>
                {t.correct} / {t.attempts}
              </td>
              <td>
                <span className="bar" aria-hidden="true">
                  <span className="bar-fill" style={{ width: `${pct}%` }} />
                </span>{' '}
                {pct}%
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function EarTabs({ active }: { active: 'intervals' | 'key' | 'chords' }) {
  const tabs = [
    { id: 'intervals', href: '#/ear', label: 'Intervals' },
    { id: 'key', href: '#/ear/key', label: 'Note in Key' },
    { id: 'chords', href: '#/ear/chords', label: 'Chords' },
  ] as const;
  return (
    <nav className="tabs" aria-label="Ear training tracks">
      {tabs.map((t) => (
        <a key={t.id} href={t.href} className="tab" aria-current={active === t.id ? 'page' : undefined}>
          {t.label}
        </a>
      ))}
    </nav>
  );
}

export function ChipPicker<T extends string | number>({
  legend,
  options,
  selected,
  onToggle,
}: {
  legend: string;
  options: readonly { value: T; label: string; title?: string }[];
  selected: readonly T[];
  onToggle: (value: T) => void;
}) {
  return (
    <fieldset className="interval-picker">
      <legend className="field-label">{legend}</legend>
      {options.map((o) => (
        <label key={String(o.value)} className="chip" title={o.title}>
          <input type="checkbox" checked={selected.includes(o.value)} onChange={() => onToggle(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function toggled<T>(list: readonly T[], value: T, sort?: (a: T, b: T) => number): T[] {
  const next = list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
  return sort ? next.sort(sort) : next;
}
