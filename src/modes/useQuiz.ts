import { useCallback, useEffect, useRef, useState } from 'react';
import { resumeAudio } from '../audio/audioContext';
import { PianoPlayer } from '../audio/audioPlayer';
import { setAudioSessionType } from '../audio/micSession';
import { progressStore } from '../state/progressStore';

export type QuizPhase = 'idle' | 'loading' | 'asking' | 'answered';

export interface QuizOptions<Q> {
  make: (previous: Q | undefined) => Q;
  /** Schedule the question's audio on a ready piano. */
  play: (piano: PianoPlayer, q: Q) => void;
  answerOf: (q: Q) => string;
  onAnswer: (q: Q, chosen: string, correct: boolean) => void;
}

/**
 * Shared Mode 1 round logic: lazy piano load (shared AudioContext), ask →
 * answer → next, session score. Mode 1 never uses the mic, so iOS gets
 * playback routing (works with the silent switch on).
 */
export function useQuiz<Q>(opts: QuizOptions<Q>) {
  const [phase, setPhase] = useState<QuizPhase>('idle');
  const [question, setQuestion] = useState<Q | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState({ attempts: 0, correct: 0 });
  const piano = useRef<PianoPlayer | null>(null);
  const latest = useRef(opts);
  latest.current = opts;

  useEffect(() => {
    setAudioSessionType('playback');
    return () => piano.current?.stopAll();
  }, []);

  const playQ = useCallback(async (q: Q) => {
    const ctx = await resumeAudio();
    piano.current ??= new PianoPlayer(ctx);
    await piano.current.ready;
    piano.current.stopAll();
    piano.current.setConcertPitch(progressStore.getSnapshot().settings.general.a4Hz);
    latest.current.play(piano.current, q);
  }, []);

  const next = useCallback(async () => {
    setError(null);
    try {
      if (!piano.current) setPhase('loading');
      const q = latest.current.make(question ?? undefined);
      setQuestion(q);
      setAnswer(null);
      await playQ(q);
      setPhase('asking');
    } catch (err) {
      setPhase('idle');
      setError(`Could not play audio: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [playQ, question]);

  const choose = useCallback(
    (id: string) => {
      if (!question || phase !== 'asking') return;
      const correct = id === latest.current.answerOf(question);
      setAnswer(id);
      setPhase('answered');
      setSession((s) => ({ attempts: s.attempts + 1, correct: s.correct + (correct ? 1 : 0) }));
      latest.current.onAnswer(question, id, correct);
    },
    [phase, question],
  );

  /** Settings changed: drop the current question so the next one uses them. */
  const restart = useCallback(() => {
    piano.current?.stopAll();
    setPhase((p) => (p === 'idle' ? p : 'idle'));
    setQuestion(null);
    setAnswer(null);
  }, []);

  return { phase, question, answer, error, session, next, choose, play: playQ, restart };
}
