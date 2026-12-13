import { useEffect, useRef, type ReactNode } from 'react';
import { forEachRecent, type PitchStore } from '../state/pitchStore';

const WINDOW_MS = 5000;
/** Vertical range either side of the target, in cents. */
const RANGE_CENTS = 100;
/** A gap longer than this (ms) breaks the line. */
const GAP_MS = 60;

interface Props {
  store: PitchStore;
  toleranceCents: number;
  /** What the thick line means here; defaults to the singing wording. */
  scoreKey?: ReactNode;
}

/**
 * Scrolling 5-second pitch history: the thin line is the instant pitch
 * (vibrato visible), the thick line the vibrato-centred pitch that is scored.
 * Up is sharp, down is flat; the shaded band is the tolerance. Canvas drawn
 * from requestAnimationFrame, so React never renders per frame.
 */
export function PitchTrail({ store, toleranceCents, scoreKey = 'the steadied pitch that is scored' }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tol = useRef(toleranceCents);
  tol.current = toleranceCents;

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    let raf = 0;
    let lastVersion = -1;
    let width = 0;
    let height = 0;
    let colors = readColors(el);

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      width = el.clientWidth;
      height = el.clientHeight;
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      colors = readColors(el);
      lastVersion = -1;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', resize);
    resize();

    const y = (cents: number) => height / 2 - (Math.max(-RANGE_CENTS, Math.min(RANGE_CENTS, cents)) / RANGE_CENTS) * (height / 2 - 4);

    const line = (now: number, pick: 'display' | 'score', color: string, lineWidth: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let prevT = -Infinity;
      let drawing = false;
      forEachRecent(store.history, now - WINDOW_MS, (t, display, score) => {
        const v = pick === 'display' ? display : score;
        const x = width - ((now - t) / WINDOW_MS) * width;
        if (Number.isNaN(v) || t - prevT > GAP_MS) drawing = false;
        if (!Number.isNaN(v)) {
          if (drawing) ctx.lineTo(x, y(v));
          else ctx.moveTo(x, y(v));
          drawing = true;
        }
        prevT = t;
      });
      ctx.stroke();
    };

    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (store.version === lastVersion || width === 0) return;
      lastVersion = store.version;
      ctx.clearRect(0, 0, width, height);
      // Tolerance band and target line.
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = colors.band;
      ctx.fillRect(0, y(tol.current), width, y(-tol.current) - y(tol.current));
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.grid;
      ctx.fillRect(0, Math.round(height / 2), width, 1);
      const now = store.latest?.output.frame.timestampMs;
      if (now === undefined) return;
      line(now, 'display', colors.raw, 1.25);
      line(now, 'score', colors.score, 3);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      scheme.removeEventListener('change', resize);
    };
  }, [store]);

  return (
    <figure className="trail">
      <div className="trail-plot">
        <span className="trail-axis top" aria-hidden="true">
          +{RANGE_CENTS}¢ sharp
        </span>
        <canvas ref={canvas} className="trail-canvas" aria-hidden="true" data-testid="pitch-trail" />
        <span className="trail-axis bottom" aria-hidden="true">
          −{RANGE_CENTS}¢ flat
        </span>
      </div>
      <figcaption className="muted small">
        Last 5 seconds: <span className="trail-key raw">thin</span> = your pitch moment to moment (vibrato shows as waves),{' '}
        <span className="trail-key score">thick</span> = {scoreKey}. Shaded band = tolerance.
      </figcaption>
    </figure>
  );
}

function readColors(el: HTMLElement) {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const accent = v('--accent', '#2856d9');
  return {
    score: accent,
    raw: v('--muted', '#5d5d66'),
    grid: v('--border', '#dddbd5'),
    band: v('--ok', '#1f7a4d'),
  };
}
