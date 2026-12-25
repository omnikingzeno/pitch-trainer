import { DEMUCS, SPLEETER, downloadBytes } from '../separation/modelManifest';
import type { Splitter } from '../separation/protocol';
import { progressStore, useProgress, withSettings } from '../state/progressStore';

const sizeMb = { quick: Math.round(downloadBytes(SPLEETER) / 1e6), best: Math.round(downloadBytes(DEMUCS) / 1e6) };

const CHOICES: readonly { id: Splitter; name: string; points: readonly string[] }[] = [
  {
    id: 'quick',
    name: 'Quick',
    points: [
      'A 4-minute song takes under a minute on most computers, and should take a few minutes on a phone.',
      'You may hear some of the singer in the music, and some music in the voice.',
      `${sizeMb.quick} MB download, once.`,
    ],
  },
  {
    id: 'best',
    name: 'Best quality',
    points: [
      'A 4-minute song takes about 2 minutes on a typical laptop, but can take 20 minutes or more on a phone.',
      'Cleaner voice and music, and drums keep their sound when you change the key.',
      `${sizeMb.best} MB download, once. Needs more memory.`,
    ],
  },
];

/** Phones and tablets are too slow for the better model. */
const suggested = (): Splitter => (window.matchMedia('(pointer: coarse)').matches ? 'quick' : 'best');

/** The model to separate songs with: the user's choice, or what suits this device. */
export function useSplitter(): Splitter {
  const { splitter } = useProgress().settings.general;
  return splitter === 'auto' ? suggested() : splitter;
}

export function SplitterChoice() {
  const chosen = useSplitter();
  return (
    <fieldset className="radio-list splitter-choice">
      <legend>How to separate it</legend>
      {CHOICES.map((c) => (
        <label key={c.id} className="radio">
          <input
            type="radio"
            name="splitter"
            value={c.id}
            checked={chosen === c.id}
            aria-describedby={`splitter-${c.id}`}
            aria-label={c.name}
            onChange={() => progressStore.update((p) => withSettings(p, 'general', { splitter: c.id }))}
          />
          <span>
            <strong>{c.name}</strong>
            {suggested() === c.id && <small className="muted"> · suggested for this device</small>}
            <ul id={`splitter-${c.id}`} className="muted small">
              {c.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
