import { useCallback, useEffect, useRef, useState } from 'react';
import { resumeAudio } from '../audio/audioContext';
import { PianoPlayer } from '../audio/audioPlayer';
import {
  BEGINNER_SET,
  INTERVALS,
  makeQuestion,
  playbackOrder,
  recordAnswer,
  type DirectionSetting,
  type IntervalQuestion,
  type IntervalStats,
} from '../audio/intervals';
import { setAudioSessionType } from '../audio/micSession';
import { midiToNoteName } from '../audio/pitchMath';

type Phase = 'idle' | 'loading' | 'asking' | 'answered';

const NOTE_SEC = 0.9;

export function EarQuiz() {
  const [enabled, setEnabled] = useState<number[]>(BEGINNER_SET);
  const [direction, setDirection] = useState<DirectionSetting>('ascending');
  const [phase, setPhase] = useState<Phase>('idle');
  const [question, setQuestion] = useState<IntervalQuestion | null>(null);
  const [answer, setAnswer] = useState<number | null>(null);
  const [stats, setStats] = useState<Record<number, IntervalStats>>({});
  const [error, setError] = useState<string | null>(null);
  const piano = useRef<PianoPlayer | null>(null);

  // Mode 1 never needs the microphone; make sure iOS uses playback routing.
  useEffect(() => {
    setAudioSessionType('playback');
    return () => piano.current?.stopAll();
  }, []);

  const ensurePiano = useCallback(async () => {
    const ctx = await resumeAudio();
    piano.current ??= new PianoPlayer(ctx);
    await piano.current.ready;
    return piano.current;
  }, []);

  const play = useCallback(
    async (q: IntervalQuestion) => {
      const p = await ensurePiano();
      p.stopAll();
      const order = playbackOrder(q);
      let t = p.now();
      for (const notes of order) {
        p.playTogether(notes, t, order.length === 1 ? 1.6 : NOTE_SEC);
        t += NOTE_SEC + 0.05;
      }
    },
    [ensurePiano],
  );

  const next = async () => {
    setError(null);
    try {
      if (!piano.current) setPhase('loading');
      const q = makeQuestion(enabled, direction, Math.random, question ?? undefined);
      setQuestion(q);
      setAnswer(null);
      await play(q);
      setPhase('asking');
    } catch (err) {
      setPhase('idle');
      setError(`Could not play audio: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const choose = (semitones: number) => {
    if (!question || phase !== 'asking') return;
    setAnswer(semitones);
    setPhase('answered');
    setStats((s) => recordAnswer(s, question.semitones, semitones === question.semitones));
  };

  const hearAnswer = async (semitones: number) => {
    if (!question) return;
    await play({ ...question, high: question.low + semitones, semitones });
  };

  const toggle = (semitones: number) =>
    setEnabled((e) => (e.includes(semitones) ? e.filter((x) => x !== semitones) : [...e, semitones].sort((a, b) => a - b)));

  const totals = Object.values(stats).reduce((a, s) => ({ attempts: a.attempts + s.attempts, correct: a.correct + s.correct }), {
    attempts: 0,
    correct: 0,
  });
  const correct = answer !== null && question !== null && answer === question.semitones;
  const choices = INTERVALS.filter((i) => enabled.includes(i.semitones));

  return (
    <div className="mode">
      <header className="mode-header">
        <h1>Ear Training: Intervals</h1>
        <p className="lede">Listen to two notes and name the distance between them.</p>
      </header>

      <section className="card quiz-card" aria-labelledby="quiz-heading">
        <h2 id="quiz-heading" className="visually-hidden">
          Question
        </h2>
        {phase === 'idle' ? (
          <div className="actions center">
            <button className="button primary" onClick={() => void next()} disabled={enabled.length < 2}>
              ▶ Start
            </button>
          </div>
        ) : (
          <>
            <div className="actions center">
              <button className="button" onClick={() => question && void play(question)} disabled={phase === 'loading'}>
                {phase === 'loading' ? 'Loading piano…' : '↻ Replay'}
              </button>
              {phase === 'answered' && (
                <button className="button primary" onClick={() => void next()}>
                  Next →
                </button>
              )}
            </div>
            <div className="answers" role="group" aria-label="Your answer">
              {choices.map((i) => {
                const state =
                  phase !== 'answered'
                    ? undefined
                    : i.semitones === question?.semitones
                      ? 'correct'
                      : i.semitones === answer
                        ? 'wrong'
                        : undefined;
                return (
                  <button
                    key={i.semitones}
                    className="answer"
                    data-state={state}
                    onClick={() => (phase === 'answered' ? void hearAnswer(i.semitones) : choose(i.semitones))}
                    disabled={phase === 'loading'}
                  >
                    <span className="answer-short">{i.short}</span>
                    <span className="answer-name">{i.name}</span>
                    {state === 'correct' && <span className="answer-mark">✓ correct</span>}
                    {state === 'wrong' && <span className="answer-mark">✗ your answer</span>}
                  </button>
                );
              })}
            </div>
            {phase === 'answered' && question && (
              <p className="feedback" role="status" data-correct={correct}>
                {correct ? '✓ Correct! ' : '✗ Not quite. '}
                It was a <strong>{INTERVALS[question.semitones - 1].name}</strong> ({midiToNoteName(question.low)}–
                {midiToNoteName(question.high)}, {question.direction}).{' '}
                <span className="muted">Tap any answer to hear it.</span>
              </p>
            )}
          </>
        )}
        {error && <p className="banner">{error}</p>}
        {totals.attempts > 0 && (
          <p className="score center" data-testid="quiz-score">
            {totals.correct} / {totals.attempts} correct
          </p>
        )}
      </section>

      <section className="card" aria-labelledby="quiz-settings">
        <h2 id="quiz-settings">Settings</h2>
        <div className="controls">
          <label className="field">
            <span className="field-label">Direction</span>
            <select value={direction} onChange={(e) => setDirection(e.target.value as DirectionSetting)}>
              <option value="ascending">Ascending (low → high)</option>
              <option value="descending">Descending (high → low)</option>
              <option value="harmonic">Harmonic (together)</option>
              <option value="mixed">Mixed</option>
            </select>
          </label>
        </div>
        <fieldset className="interval-picker">
          <legend className="field-label">Intervals to practise (pick at least two)</legend>
          {INTERVALS.map((i) => (
            <label key={i.semitones} className="chip">
              <input type="checkbox" checked={enabled.includes(i.semitones)} onChange={() => toggle(i.semitones)} />
              <span>{i.short}</span>
            </label>
          ))}
        </fieldset>
        {Object.keys(stats).length > 0 && (
          <table className="stats-table">
            <thead>
              <tr>
                <th>Interval</th>
                <th>Correct</th>
              </tr>
            </thead>
            <tbody>
              {INTERVALS.filter((i) => stats[i.semitones]).map((i) => (
                <tr key={i.semitones}>
                  <td>{i.name}</td>
                  <td>
                    {stats[i.semitones].correct} / {stats[i.semitones].attempts}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
