import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MidiGestures, type GestureRule } from '../audio/midiInput';
import { midiStore, useMidi } from '../state/midiStore';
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
  /** Answering on a MIDI keyboard. */
  midi?: MidiAnswering;
}

export interface MidiAnswering {
  rule: GestureRule;
  /** Map the played notes to a choice id, or null if they match no answer. */
  resolve: (notes: number[]) => string | null;
  /** What to play, e.g. "play the two notes". */
  hint: string;
}

/** Keys for choices 1–12: 1…9, 0, −, =. */
export const CHOICE_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='] as const;

/** What a key press means for the quiz, or null to let the browser handle it. */
export function quizKeyAction(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'> & { targetTag?: string; editable?: boolean },
  phase: QuizCardProps['phase'],
  choiceCount: number,
): { kind: 'start' | 'replay' } | { kind: 'choice'; index: number } | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.editable) return null;
  const tag = e.targetTag?.toUpperCase();
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return null;
  const onButton = tag === 'BUTTON' || tag === 'A';
  if (phase === 'loading') return null;
  if (e.key === ' ' && !onButton) return { kind: phase === 'idle' ? 'start' : 'replay' };
  if (e.key === 'Enter' && !onButton && (phase === 'idle' || phase === 'answered')) return { kind: 'start' };
  const index = (CHOICE_KEYS as readonly string[]).indexOf(e.key);
  if (index >= 0 && index < choiceCount && phase !== 'idle') return { kind: 'choice', index };
  return null;
}

export function QuizCard(p: QuizCardProps) {
  const correct = p.answer !== null && p.answer === p.correctId;
  const latest = useRef(p);
  latest.current = p;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const c = latest.current;
      const target = e.target as HTMLElement | null;
      const action = quizKeyAction(
        { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, targetTag: target?.tagName, editable: target?.isContentEditable },
        c.phase,
        c.choices.length,
      );
      if (!action) return;
      e.preventDefault();
      if (action.kind === 'start') {
        if (!c.startDisabled) c.onStart();
      } else if (action.kind === 'replay') c.onReplay();
      else if (action.kind === 'choice') {
        const id = c.choices[action.index].id;
        if (c.phase === 'answered') c.onHear(id);
        else c.onChoose(id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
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
                  {CHOICE_KEYS[p.choices.indexOf(c)] && (
                    <kbd className="answer-key" aria-hidden="true">
                      {CHOICE_KEYS[p.choices.indexOf(c)]}
                    </kbd>
                  )}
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
      {p.midi && <MidiPanel {...p} midi={p.midi} />}
      <p className="muted small center keys-hint">
        Keyboard: <kbd>1</kbd>–<kbd>9</kbd> answer · <kbd>Space</kbd> {p.phase === 'idle' ? 'start' : 'replay'} · <kbd>Enter</kbd> next
      </p>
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

/** MIDI keyboard connection and gesture → answer wiring for one quiz. */
function MidiPanel(p: QuizCardProps & { midi: MidiAnswering }) {
  const midi = useMidi();
  const [note, setNote] = useState<string | null>(null);
  const latest = useRef(p);
  latest.current = p;

  useEffect(() => {
    if (midi.status !== 'on') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gestures = new MidiGestures(latest.current.midi.rule, (notes) => {
      const c = latest.current;
      if (c.phase === 'idle' || c.phase === 'loading') return;
      const id = c.midi.resolve(notes);
      if (id === null || !c.choices.some((x) => x.id === id)) {
        setNote('That doesn’t match any of the answers. Try again.');
        return;
      }
      setNote(null);
      if (c.phase === 'answered') c.onHear(id);
      else c.onChoose(id);
    });
    const off = midiStore.onNote((n) => {
      const now = performance.now();
      gestures.noteOn(n, now);
      const due = gestures.dueAt;
      if (due !== null) {
        clearTimeout(timer);
        timer = setTimeout(() => gestures.flush(performance.now()), Math.max(0, due - now) + 5);
      }
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [midi.status, p.midi.rule]);

  if (!midi.supported) return null;
  return (
    <div className="midi-panel center" data-testid="midi-panel">
      {midi.status === 'on' ? (
        <p className="small">
          🎹{' '}
          {midi.inputs.length ? (
            <>
              <strong>{midi.inputs.join(', ')}</strong>: {p.midi.hint} to answer.
            </>
          ) : (
            'MIDI is on. Plug in a keyboard to answer with it.'
          )}{' '}
          <button className="link-button" onClick={() => midiStore.disconnect()}>
            Turn off
          </button>
        </p>
      ) : (
        <button className="button small-button" onClick={() => void midiStore.connect()} disabled={midi.status === 'connecting'}>
          🎹 {midi.status === 'connecting' ? 'Connecting…' : 'Answer with a MIDI keyboard'}
        </button>
      )}
      {midi.status === 'denied' && <p className="banner">MIDI access was blocked. Allow MIDI devices for this site in your browser settings.</p>}
      {midi.status === 'error' && <p className="banner">Could not open MIDI: {midi.error}</p>}
      {note && (
        <p className="muted small" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
