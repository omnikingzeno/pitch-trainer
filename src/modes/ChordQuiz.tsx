import { chordFromNotes } from '../audio/midiInput';
import type { PianoPlayer } from '../audio/audioPlayer';
import { CHORD_BY_ID, CHORD_QUALITIES, INVERSION_NAMES, asQuality, makeChordQuestion, type ChordQuestion } from '../audio/chords';
import { formatMidi } from '../audio/notation';
import { ChipPicker, EarTabs, QuizCard, StatsTable, toggled } from '../components/QuizCard';
import { progressStore, useProgress, withAnswer, withSettings, type ChordPlaybackSetting } from '../state/progressStore';
import { useQuiz } from './useQuiz';

const ARP_STEP_SEC = 0.32;

function chordPlayer(playback: ChordPlaybackSetting) {
  return (piano: PianoPlayer, q: ChordQuestion) => {
    let t = piano.now();
    if (playback === 'arpeggio') {
      // Each note rings on under the next, then the full chord.
      q.notes.forEach((n, i) => piano.playTogether([n], t + i * ARP_STEP_SEC, 2));
      t += q.notes.length * ARP_STEP_SEC + 0.15;
    }
    piano.playTogether(q.notes, t, 1.8, 80);
  };
}

export function ChordQuiz() {
  const progress = useProgress();
  const { qualities, inversions, playback } = progress.settings.chords;
  const fmt = progress.settings.general;
  const enabled = CHORD_QUALITIES.filter((c) => qualities.includes(c.id)).map((c) => c.id);

  const quiz = useQuiz<ChordQuestion>({
    make: (prev) => makeChordQuestion(enabled, inversions, Math.random, prev),
    play: chordPlayer(playback),
    answerOf: (q) => q.quality,
    onAnswer: (q, _chosen, correct) => progressStore.update((p) => withAnswer(p, 'chords', q.quality, correct)),
  });

  const setSettings = (patch: Partial<typeof progress.settings.chords>) => {
    progressStore.update((p) => withSettings(p, 'chords', patch));
    quiz.restart();
  };

  const q = quiz.question;
  const def = q && CHORD_BY_ID.get(q.quality);
  const choices = CHORD_QUALITIES.filter((c) => enabled.includes(c.id)).map((c) => ({ id: c.id, short: c.symbol, name: c.name }));

  return (
    <div className="mode">
      <header className="mode-header">
        <EarTabs active="chords" />
        <h1>Ear Training: Chord Quality</h1>
        <p className="lede">Listen to a chord and name its quality: major, minor, diminished and more.</p>
      </header>

      <QuizCard
        phase={quiz.phase}
        choices={choices}
        correctId={q?.quality ?? null}
        answer={quiz.answer}
        startDisabled={enabled.length < 2}
        startHint="Pick at least two chord qualities below."
        error={quiz.error}
        session={quiz.session}
        onStart={() => void quiz.next()}
        onReplay={() => q && void quiz.play(q)}
        onChoose={quiz.choose}
        midi={{ rule: 'cluster', resolve: (notes) => chordFromNotes(notes, enabled), hint: 'play the chord (any voicing)' }}
        onHear={(id) => q && void quiz.play(asQuality(q, id))}
        feedback={
          q &&
          def && (
            <>
              It was <strong>{def.name}</strong> on {formatMidi(q.root, fmt)}
              {q.inversion > 0 && `, ${INVERSION_NAMES[q.inversion]}`} ({q.notes.map((n) => formatMidi(n, fmt)).join(' ')}).
            </>
          )
        }
      />

      <section className="card" aria-labelledby="chord-settings">
        <h2 id="chord-settings">Settings</h2>
        <div className="controls">
          <label className="field">
            <span className="field-label">Playback</span>
            <select value={playback} onChange={(e) => setSettings({ playback: e.target.value as ChordPlaybackSetting })}>
              <option value="block">Block chord (all notes together)</option>
              <option value="arpeggio">Arpeggio, then block chord</option>
            </select>
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={inversions} onChange={(e) => setSettings({ inversions: e.target.checked })} />
            <span>
              Include inversions <small>(the lowest note is not always the root)</small>
            </span>
          </label>
        </div>
        <ChipPicker
          legend="Chord qualities to practise (pick at least two)"
          options={CHORD_QUALITIES.map((c) => ({ value: c.id, label: c.name }))}
          selected={enabled}
          onToggle={(v) => setSettings({ qualities: toggled(enabled, v) })}
        />
        <StatsTable
          caption="Your accuracy (saved on this device)"
          rows={CHORD_QUALITIES.map((c) => ({ id: c.id, label: c.name, tally: progress.chords[c.id] }))}
        />
      </section>
    </div>
  );
}
