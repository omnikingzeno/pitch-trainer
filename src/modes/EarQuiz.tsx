import { intervalFromNotes } from '../audio/midiInput';
import { INTERVALS, makeQuestion, playbackOrder, type DirectionSetting, type IntervalQuestion } from '../audio/intervals';
import { formatMidi } from '../audio/notation';
import { ChipPicker, EarTabs, QuizCard, StatsTable, toggled } from '../components/QuizCard';
import { progressStore, useProgress, withAnswer, withSettings } from '../state/progressStore';
import { useQuiz } from './useQuiz';

const NOTE_SEC = 0.9;

function playInterval(piano: import('../audio/audioPlayer').PianoPlayer, q: IntervalQuestion) {
  const order = playbackOrder(q);
  let t = piano.now();
  for (const notes of order) {
    piano.playTogether(notes, t, order.length === 1 ? 1.6 : NOTE_SEC);
    t += NOTE_SEC + 0.05;
  }
}

export function EarQuiz() {
  const progress = useProgress();
  const { enabled, direction } = progress.settings.intervals;
  const fmt = progress.settings.general;

  const quiz = useQuiz<IntervalQuestion>({
    make: (prev) => makeQuestion(enabled, direction, Math.random, prev),
    play: playInterval,
    answerOf: (q) => String(q.semitones),
    onAnswer: (q, _chosen, correct) => progressStore.update((p) => withAnswer(p, 'intervals', String(q.semitones), correct)),
  });

  const setSettings = (patch: Partial<typeof progress.settings.intervals>) => {
    progressStore.update((p) => withSettings(p, 'intervals', patch));
    quiz.restart();
  };

  const q = quiz.question;
  const choices = INTERVALS.filter((i) => enabled.includes(i.semitones)).map((i) => ({
    id: String(i.semitones),
    short: i.short,
    name: i.name,
  }));

  return (
    <div className="mode">
      <header className="mode-header">
        <EarTabs active="intervals" />
        <h1>Ear Training: Intervals</h1>
        <p className="lede">Listen to two notes and name the distance between them.</p>
      </header>

      <QuizCard
        phase={quiz.phase}
        choices={choices}
        correctId={q ? String(q.semitones) : null}
        answer={quiz.answer}
        startDisabled={enabled.length < 2}
        startHint="Pick at least two intervals below."
        error={quiz.error}
        session={quiz.session}
        onStart={() => void quiz.next()}
        onReplay={() => q && void quiz.play(q)}
        onChoose={quiz.choose}
        midi={{ rule: 'two', resolve: intervalFromNotes, hint: 'play the two notes' }}
        onHear={(id) => q && void quiz.play({ ...q, semitones: Number(id), high: q.low + Number(id) })}
        feedback={
          q && (
            <>
              It was a <strong>{INTERVALS[q.semitones - 1].name}</strong> ({formatMidi(q.low, fmt)}–{formatMidi(q.high, fmt)},{' '}
              {q.direction}).
            </>
          )
        }
      />

      <section className="card" aria-labelledby="quiz-settings">
        <h2 id="quiz-settings">Settings</h2>
        <div className="controls">
          <label className="field">
            <span className="field-label">Direction</span>
            <select value={direction} onChange={(e) => setSettings({ direction: e.target.value as DirectionSetting })}>
              <option value="ascending">Ascending (low → high)</option>
              <option value="descending">Descending (high → low)</option>
              <option value="harmonic">Harmonic (together)</option>
              <option value="mixed">Mixed</option>
            </select>
          </label>
        </div>
        <ChipPicker
          legend="Intervals to practise (pick at least two)"
          options={INTERVALS.map((i) => ({ value: i.semitones, label: i.short, title: i.name }))}
          selected={enabled}
          onToggle={(v) => setSettings({ enabled: toggled(enabled, v, (a, b) => a - b) })}
        />
        <StatsTable
          caption="Your accuracy (saved on this device)"
          rows={INTERVALS.map((i) => ({ id: String(i.semitones), label: i.name, tally: progress.intervals[String(i.semitones)] }))}
        />
      </section>
    </div>
  );
}
