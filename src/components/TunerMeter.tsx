import { useEffect, useRef } from 'react';
import { DEFAULT_FORMAT, formatMidi, formatMidiLong, type NoteFormat } from '../audio/notation';
import { TUNER_IN_TUNE_CENTS, type TunerReading } from '../audio/tuner';
import type { PitchStore } from '../state/pitchStore';

/** Visible needle range in cents either side of the note. */
const RANGE_CENTS = 50;

const STATUS_TEXT: Record<TunerReading['status'], { symbol: string; label: string }> = {
  silent: { symbol: '…', label: 'Play a note' },
  flat: { symbol: '▲', label: 'Tune up' },
  'in-tune': { symbol: '●', label: 'In tune' },
  sharp: { symbol: '▼', label: 'Tune down' },
};

interface Props {
  /** Bumped once per analysed frame; the meter redraws when it changes. */
  store: PitchStore;
  reading: { readonly current: TunerReading };
  format?: NoteFormat;
}

/**
 * Tuner display: big note name, cents and Hz, and a needle over a ±50¢ track
 * with the in-tune zone shaded. As with the singing meter, the symbol, text
 * and needle position all carry the information, so colour is never the only
 * cue. The last note stays on screen (dimmed) after the sound stops, which
 * helps with plucked strings that fade quickly. Drawn from
 * requestAnimationFrame: no React renders per frame.
 */
export function TunerMeter({ store, reading, format = DEFAULT_FORMAT }: Props) {
  const fmt = useRef(format);
  fmt.current = format;
  const root = useRef<HTMLDivElement>(null);
  const note = useRef<HTMLSpanElement>(null);
  const symbol = useRef<HTMLSpanElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const cents = useRef<HTMLSpanElement>(null);
  const hz = useRef<HTMLSpanElement>(null);
  const needle = useRef<HTMLDivElement>(null);
  const center = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    let lastVersion = -1;
    let lastFormat = fmt.current;
    let lastMidi: number | null = null;
    const text = (el: HTMLElement | null, v: string) => {
      if (el && el.textContent !== v) el.textContent = v;
    };
    const pos = (c: number) => `translateX(${(Math.max(-RANGE_CENTS, Math.min(RANGE_CENTS, c)) / RANGE_CENTS) * 50}%)`;

    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (store.version === lastVersion && fmt.current === lastFormat) return;
      lastVersion = store.version;
      lastFormat = fmt.current;
      const r = reading.current;
      if (root.current) root.current.dataset.status = r.status;
      text(symbol.current, STATUS_TEXT[r.status].symbol);
      text(label.current, STATUS_TEXT[r.status].label);

      if (r.targetMidi !== null) lastMidi = r.targetMidi;
      text(note.current, lastMidi === null ? '–' : formatMidi(lastMidi, fmt.current));
      note.current?.setAttribute('aria-label', lastMidi === null ? 'No note yet' : formatMidiLong(lastMidi, fmt.current));
      if (r.status !== 'silent') {
        const c = r.cents!;
        text(cents.current, `${c >= 0 ? '+' : '−'}${Math.abs(c).toFixed(0)}¢`);
        text(hz.current, `${r.hz!.toFixed(1)} Hz`);
      }

      if (needle.current) {
        needle.current.style.transform = pos(r.needleCents ?? 0);
        needle.current.style.opacity = r.needleCents === null ? '0' : '1';
      }
      if (center.current) {
        center.current.style.transform = pos(r.cents ?? 0);
        center.current.style.opacity = r.cents === null ? '0' : '1';
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [store, reading]);

  const zone = (TUNER_IN_TUNE_CENTS / RANGE_CENTS) * 50;

  return (
    <div className="meter tuner-meter" ref={root} data-status="silent">
      <div className="tuner-readout">
        <span className="tuner-note" ref={note} data-testid="tuner-note" aria-label="No note yet">
          –
        </span>
        <span className="tuner-numbers">
          <span className="meter-cents" ref={cents} data-testid="tuner-cents" />
          <span className="tuner-hz" ref={hz} data-testid="tuner-hz" />
        </span>
      </div>
      <div className="meter-status" role="status" aria-live="polite">
        <span className="meter-symbol" ref={symbol} aria-hidden="true">
          …
        </span>
        <span className="meter-label" ref={label}>
          Play a note
        </span>
      </div>
      <div className="meter-track" aria-hidden="true">
        <div className="meter-zone" style={{ left: `${50 - zone}%`, right: `${50 - zone}%` }} />
        <div className="meter-target" />
        <div className="meter-center" ref={center} />
        <div className="meter-needle" ref={needle} />
      </div>
      <div className="meter-scale" aria-hidden="true">
        <span>▲ flat</span>
        <span>±{TUNER_IN_TUNE_CENTS}¢</span>
        <span>sharp ▼</span>
      </div>
    </div>
  );
}
