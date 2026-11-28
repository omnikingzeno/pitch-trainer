import { useEffect, useRef } from 'react';
import type { TelemetryStore } from '../state/telemetryStore';
import { nearestNote, rmsToDbfs } from '../audio/pitchMath';

export interface LiveGateState {
  voiced: boolean;
  noiseFloorRms: number;
  gateOn: number;
}

interface Props {
  store: TelemetryStore;
  gate: { current: LiveGateState };
}

type FieldKey =
  | 'note'
  | 'cents'
  | 'hz'
  | 'clarity'
  | 'rms'
  | 'peak'
  | 'clip'
  | 'voiced'
  | 'floor'
  | 'gate'
  | 'hb'
  | 'fps'
  | 'hop';

/**
 * rAF-driven telemetry readout: writes straight to DOM nodes from the
 * non-React telemetry store, so ~94 Hz frames cause zero React re-renders.
 */
export function LiveReadout({ store, gate }: Props) {
  const refs = useRef<Partial<Record<FieldKey, HTMLElement | null>>>({});
  const needle = useRef<HTMLDivElement | null>(null);
  const meter = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let raf = 0;
    let lastVersion = -1;
    const set = (k: FieldKey, text: string) => {
      const el = refs.current[k];
      if (el && el.textContent !== text) el.textContent = text;
    };
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const f = store.latest;
      if (!f || store.version === lastVersion) return;
      lastVersion = store.version;
      const g = gate.current;
      const pitched = f.frequencyHz > 0;
      const nn = pitched ? nearestNote(f.frequencyHz) : null;

      set('note', g.voiced && nn ? nn.name : '–');
      set('cents', g.voiced && nn ? `${nn.cents >= 0 ? '+' : ''}${nn.cents.toFixed(1)}¢` : '');
      set('hz', pitched ? `${f.frequencyHz.toFixed(2)} Hz` : '—');
      set('clarity', f.clarity.toFixed(3));
      set('rms', `${rmsToDbfs(f.rms).toFixed(1)} dBFS`);
      set('peak', f.rawPeak.toFixed(3));
      set('clip', f.isClipping ? 'CLIPPING' : 'ok');
      set('voiced', g.voiced ? 'voiced' : 'unvoiced');
      set('floor', `${rmsToDbfs(g.noiseFloorRms).toFixed(1)} dBFS`);
      set('gate', `${rmsToDbfs(g.gateOn).toFixed(1)} dBFS`);
      set('hb', f.highBandRatio === null ? 'off' : f.highBandRatio.toExponential(2));
      set('fps', `${store.frameRate()} /s`);
      set('hop', String(f.hopSize));

      if (meter.current) {
        meter.current.dataset.clip = String(f.isClipping);
        meter.current.dataset.voiced = String(g.voiced);
      }
      if (needle.current) {
        const cents = g.voiced && nn ? Math.max(-50, Math.min(50, nn.cents)) : 0;
        needle.current.style.transform = `translateX(${cents}%)`;
        needle.current.style.opacity = g.voiced ? '1' : '0.25';
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [store, gate]);

  const bind = (k: FieldKey) => (el: HTMLElement | null) => {
    refs.current[k] = el;
  };

  return (
    <div className="readout" ref={meter} data-clip="false" data-voiced="false">
      <div className="readout-note" aria-live="off">
        <span className="note-name" ref={bind('note')}>
          –
        </span>
        <span className="note-cents" ref={bind('cents')} />
      </div>
      <div className="cents-track" aria-hidden="true">
        <span className="tick left">−50¢</span>
        <span className="tick center">0</span>
        <span className="tick right">+50¢</span>
        <div className="needle-lane">
          <div className="needle" ref={needle} />
        </div>
      </div>
      <dl className="stats">
        <Stat label="Frequency" bind={bind('hz')} />
        <Stat label="Clarity" bind={bind('clarity')} />
        <Stat label="RMS (filtered)" bind={bind('rms')} />
        <Stat label="Raw peak" bind={bind('peak')} />
        <Stat label="Clipping" bind={bind('clip')} />
        <Stat label="Gate" bind={bind('voiced')} />
        <Stat label="Noise floor" bind={bind('floor')} />
        <Stat label="Gate-on level" bind={bind('gate')} />
        <Stat label="High-band ratio" bind={bind('hb')} />
        <Stat label="Frame rate" bind={bind('fps')} />
        <Stat label="Hop" bind={bind('hop')} />
      </dl>
    </div>
  );
}

function Stat({ label, bind }: { label: string; bind: (el: HTMLElement | null) => void }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd ref={bind}>—</dd>
    </div>
  );
}
