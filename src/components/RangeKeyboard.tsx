import { formatMidi, type NoteFormat } from '../audio/notation';

/** C2–C6 is always shown; it grows by octaves when the notes need it. */
const DEFAULT_LOW = 36;
const DEFAULT_HIGH = 84;
const WHITE = [0, 2, 4, 5, 7, 9, 11];
const KEY_W = 10;
const KEY_H = 56;
const BLACK_W = 6;
const BLACK_H = 34;

const isWhite = (midi: number) => WHITE.includes(midi % 12);
/** White keys below this one, counted from MIDI 0. */
const whiteIndex = (midi: number) => Math.floor(midi / 12) * 7 + WHITE.filter((w) => w < midi % 12).length;

interface Props {
  /** Notes held so far. */
  notes: readonly number[];
  /** Range to shade, usually the lowest to the highest note. */
  low: number | null;
  high: number | null;
  /** Note being sung now. */
  live?: number | null;
  /** Notes to mark as out of reach. */
  outside?: readonly number[];
  /** Replaces the default description for screen readers. */
  label?: string;
  format: NoteFormat;
}

/** Piano keyboard showing the held notes (solid), the range between them (tinted) and the live note (outlined). */
export function RangeKeyboard({ notes, low, high, live = null, outside = [], label: customLabel, format }: Props) {
  const from = Math.floor(Math.min(DEFAULT_LOW, low ?? DEFAULT_LOW, live ?? DEFAULT_LOW, ...outside) / 12) * 12;
  const to = Math.ceil(Math.max(DEFAULT_HIGH, high ?? DEFAULT_HIGH, live ?? DEFAULT_HIGH, ...outside) / 12) * 12;
  const keys = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const x0 = whiteIndex(from);
  const width = (whiteIndex(to) - x0 + 1) * KEY_W;

  const cls = (m: number) => {
    const inRange = low !== null && high !== null && m >= low && m <= high;
    return [
      'range-key',
      isWhite(m) ? 'white' : 'black',
      outside.includes(m) ? 'outside' : notes.includes(m) ? 'held' : inRange ? 'within' : '',
      m === live ? 'live' : '',
    ]
      .filter(Boolean)
      .join(' ');
  };
  const label =
    customLabel !== undefined
      ? customLabel
      : low === null || high === null
      ? 'Piano keyboard, no notes yet'
      : low === high
        ? `Piano keyboard, one note so far: ${formatMidi(low, format)}`
        : `Piano keyboard, ${formatMidi(low, format)} to ${formatMidi(high, format)} filled in`;

  return (
    <svg className="range-keyboard" viewBox={`-0.5 -0.5 ${width + 1} ${KEY_H + 14}`} role="img" aria-label={label}>
      {keys.filter(isWhite).map((m) => (
        <rect key={m} className={cls(m)} x={(whiteIndex(m) - x0) * KEY_W} y={0} width={KEY_W} height={KEY_H} rx={1} />
      ))}
      {keys
        .filter((m) => !isWhite(m))
        .map((m) => (
          <rect key={m} className={cls(m)} x={(whiteIndex(m) - x0) * KEY_W - BLACK_W / 2} y={0} width={BLACK_W} height={BLACK_H} rx={1} />
        ))}
      {keys
        .filter((m) => m % 12 === 0)
        .map((m) => (
          <text key={m} className="range-key-label" x={(whiteIndex(m) - x0) * KEY_W + KEY_W / 2} y={KEY_H + 10} textAnchor="middle">
            {formatMidi(m, format)}
          </text>
        ))}
    </svg>
  );
}
