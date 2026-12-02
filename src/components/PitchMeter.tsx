import { useEffect, useRef } from 'react';
import { DEFAULT_FORMAT, formatMidi, type NoteFormat } from '../audio/notation';
import { A4_HZ, absCentsToHz, nearestNote } from '../audio/pitchMath';
import type { PitchStatus } from '../audio/scoringEngine';
import type { PitchStore } from '../state/pitchStore';

/** Visible needle range in cents either side of the target. */
const RANGE_CENTS = 50;

const STATUS_TEXT: Record<PitchStatus, { symbol: string; label: string }> = {
  silent: { symbol: '…', label: 'Listening' },
  settling: { symbol: '◌', label: 'Finding your note' },
  flat: { symbol: '▲', label: 'Higher' },
  'in-tune': { symbol: '●', label: 'In tune' },
  sharp: { symbol: '▼', label: 'Lower' },
};

interface Props {
  store: PitchStore;
  toleranceCents: number;
  /** Note-name notation for "You're singing". */
  format?: NoteFormat;
  /** Concert pitch used to name the sung note. */
  a4Hz?: number;
}

/**
 * Color-blind-accessible tuning meter. Position (needle), symbol (▲ ● ▼),
 * numeric cents and a text label all carry the same information, so color is
 * never the only cue. Driven by requestAnimationFrame: zero React renders per frame.
 */
export function PitchMeter({ store, toleranceCents, format = DEFAULT_FORMAT, a4Hz = A4_HZ }: Props) {
  // Read by the rAF loop without restarting it.
  const naming = useRef({ format, a4Hz });
  naming.current = { format, a4Hz };
  const root = useRef<HTMLDivElement>(null);
  const needle = useRef<HTMLDivElement>(null);
  const center = useRef<HTMLDivElement>(null);
  const symbol = useRef<HTMLSpanElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const cents = useRef<HTMLSpanElement>(null);
  const sung = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let raf = 0;
    let lastVersion = -1;
    const text = (el: HTMLElement | null, v: string) => {
      if (el && el.textContent !== v) el.textContent = v;
    };
    const pos = (c: number) => `translateX(${(Math.max(-RANGE_CENTS, Math.min(RANGE_CENTS, c)) / RANGE_CENTS) * 50}%)`;

    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (store.version === lastVersion) return;
      lastVersion = store.version;
      const snap = store.latest;
      const status: PitchStatus = snap?.score.status ?? 'silent';
      const err = snap?.score.displayErrorCents ?? null;
      const scoreErr = snap?.score.scoreErrorCents ?? null;
      const shown = status === 'settling' ? err : (scoreErr ?? err);

      if (root.current) root.current.dataset.status = status;
      text(symbol.current, STATUS_TEXT[status].symbol);
      text(label.current, STATUS_TEXT[status].label);
      text(cents.current, shown === null ? '' : `${shown >= 0 ? '+' : '−'}${Math.abs(shown).toFixed(0)}¢`);
      const abs = snap?.output.pitch.displayAbsCents ?? null;
      const { format: f, a4Hz: a4 } = naming.current;
      text(sung.current, abs === null ? '' : formatMidi(nearestNote(absCentsToHz(abs), a4).midi, f));

      if (needle.current) {
        needle.current.style.transform = pos(err ?? 0);
        needle.current.style.opacity = err === null ? '0' : '1';
      }
      if (center.current) {
        center.current.style.transform = pos(scoreErr ?? 0);
        center.current.style.opacity = scoreErr === null ? '0' : '1';
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [store]);

  const zone = (toleranceCents / RANGE_CENTS) * 50;

  return (
    <div className="meter" ref={root} data-status="silent">
      <div className="meter-status" role="status" aria-live="polite">
        <span className="meter-symbol" ref={symbol} aria-hidden="true">
          …
        </span>
        <span className="meter-label" ref={label}>
          Listening
        </span>
        <span className="meter-cents" ref={cents} />
      </div>
      <div className="meter-track" aria-hidden="true">
        <div className="meter-zone" style={{ left: `${50 - zone}%`, right: `${50 - zone}%` }} />
        <div className="meter-target" />
        <div className="meter-center" ref={center} />
        <div className="meter-needle" ref={needle} />
      </div>
      <div className="meter-scale" aria-hidden="true">
        <span>▲ flat</span>
        <span>target</span>
        <span>sharp ▼</span>
      </div>
      <div className="meter-sung">
        You’re singing: <strong ref={sung} />
      </div>
    </div>
  );
}
