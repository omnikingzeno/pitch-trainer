import type { PianoPlayer } from '../audio/audioPlayer';
import {
  DEGREES,
  asDegree,
  keyName,
  makeKeyQuestion,
  pretty,
  progressKey,
  spelledScale,
  type Anchor,
  type KeyMode,
  type KeyQuestion,
} from '../audio/noteInKey';
import { ChipPicker, EarTabs, QuizCard, StatsTable, toggled } from '../components/QuizCard';
import { progressStore, useProgress, withAnswer, withSettings } from '../state/progressStore';
import { useQuiz } from './useQuiz';

const CHORD_SEC = 0.75;
const TARGET_GAP_SEC = 0.45;

function playKeyQuestion(piano: PianoPlayer, q: KeyQuestion) {
  let t = piano.now();
  for (const chord of q.anchor) {
    piano.playTogether(chord, t, q.anchor.length === 1 ? 1.2 : CHORD_SEC, 70);
    t += (q.anchor.length === 1 ? 1.2 : CHORD_SEC) + 0.05;
  }
  if (q.anchor.length) t += TARGET_GAP_SEC;
  piano.playTogether([q.target], t, 1.4, 95);
}

const TONIC_OPTIONS = Array.from({ length: 12 }, (_, pc) => pc);

export function NoteInKeyQuiz() {
  const progress = useProgress();
  const s = progress.settings.noteInKey;

  const quiz = useQuiz<KeyQuestion>({
    make: (prev) => makeKeyQuestion(s, Math.random, prev),
    play: playKeyQuestion,
    answerOf: (q) => String(q.degree),
    onAnswer: (q, _chosen, correct) =>
      progressStore.update((p) => withAnswer(p, 'notesInKey', progressKey(q.mode, q.degree), correct)),
  });

  const setSettings = (patch: Partial<typeof s>) => {
    progressStore.update((p) => withSettings(p, 'noteInKey', patch));
    quiz.restart();
  };

  const q = quiz.question;
  const degrees = DEGREES[s.mode];
  const choices = degrees
    .filter((d) => s.degrees.includes(d.degree))
    .map((d) => ({ id: String(d.degree), short: d.label, name: d.solfege }));
  const answerDef = q && DEGREES[q.mode][q.degree - 1];

  return (
    <div className="mode">
      <header className="mode-header">
        <EarTabs active="key" />
        <h1>Ear Training: Note in Key</h1>
        <p className="lede">
          Hear the key, then a single note. Name the note’s scale degree: how it sounds against the home note.
        </p>
      </header>

      {q && quiz.phase !== 'idle' && (
        <p className="key-badge center" data-testid="active-key">
          Key: <strong>{keyName(q.tonic, q.mode)}</strong>
        </p>
      )}

      <QuizCard
        phase={quiz.phase}
        choices={choices}
        correctId={q ? String(q.degree) : null}
        answer={quiz.answer}
        startDisabled={s.degrees.length < 2}
        startHint="Pick at least two scale degrees below."
        error={quiz.error}
        session={quiz.session}
        onStart={() => void quiz.next()}
        onReplay={() => q && void quiz.play(q)}
        onChoose={quiz.choose}
        onHear={(id) => q && void quiz.play({ ...asDegree(q, Number(id)), anchor: [] })}
        feedback={
          q &&
          answerDef && (
            <>
              It was{' '}
              <strong>
                {answerDef.label} ({answerDef.solfege})
              </strong>
              : {pretty(spelledScale(q.tonic, q.mode)[q.degree - 1])} in {keyName(q.tonic, q.mode)}.
            </>
          )
        }
      />

      <section className="card" aria-labelledby="key-settings">
        <h2 id="key-settings">Settings</h2>
        <div className="controls">
          <label className="field">
            <span className="field-label">Key</span>
            <select
              value={String(s.tonic)}
              onChange={(e) => setSettings({ tonic: e.target.value === 'random' ? 'random' : Number(e.target.value) })}
            >
              <option value="random">New key every question</option>
              {TONIC_OPTIONS.map((pc) => (
                <option key={pc} value={pc}>
                  {keyName(pc, s.mode)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Mode</span>
            <select value={s.mode} onChange={(e) => setSettings({ mode: e.target.value as KeyMode })}>
              <option value="major">Major</option>
              <option value="minor">Minor (natural)</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Before each note, play</span>
            <select value={s.anchor} onChange={(e) => setSettings({ anchor: e.target.value as Anchor })}>
              <option value="cadence">I–IV–V–I cadence</option>
              <option value="tonic">Tonic chord only</option>
              <option value="none">Nothing (advanced)</option>
            </select>
          </label>
        </div>
        <ChipPicker
          legend="Scale degrees to practise (pick at least two)"
          options={degrees.map((d) => ({ value: d.degree, label: `${d.label} ${d.solfege}` }))}
          selected={s.degrees}
          onToggle={(v) => setSettings({ degrees: toggled(s.degrees, v, (a, b) => a - b) })}
        />
        <StatsTable
          caption={`Your accuracy in ${s.mode} keys (saved on this device)`}
          rows={degrees.map((d) => ({
            id: String(d.degree),
            label: `${d.label} ${d.solfege}`,
            tally: progress.notesInKey[progressKey(s.mode, d.degree)],
          }))}
        />
      </section>
    </div>
  );
}
