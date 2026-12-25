import { useEffect, useMemo, useRef, useState } from 'react';
import { getAudioContext, resumeAudio } from '../audio/audioContext';
import { DEFAULT_INPUT_LATENCY_EST_SEC, MicSession, listInputDevices, type InputDevice } from '../audio/micSession';
import { formatMidi, type NoteFormat } from '../audio/notation';
import { absCentsToHz, hzToMidi } from '../audio/pitchMath';
import { PitchPipeline } from '../audio/pitchPipeline';
import { DISPLAY_MEDIAN_MS } from '../audio/pitchTracker';
import { IN_TUNE_SEMITONES, VoiceTrail, firstAtLeast, matchesSong, noteAt } from '../audio/singAlong';
import { VOICE_DELAY_MAX_MS, VOICE_DELAY_MIN_MS, progressStore, useProgress, withSettings } from '../state/progressStore';
import type { SavedSong } from '../state/songStore';
import { MicDevicePicker } from './MicDevicePicker';

/** Seconds shown before and after the present moment. */
const PAST_SEC = 2;
const AHEAD_SEC = 4;
const MIN_SPAN_SEMITONES = 14;
/** A longer gap (ms) breaks the voice's line. */
const GAP_MS = 80;
/** How long the last sung pitch stays on show. */
const LINGER_MS = 250;

interface Live {
  /** As sung, on the song's tuning. */
  midi: number;
  /** Moved to the song's octave. */
  placed: number;
  octave: number;
  at: number;
}

interface Props {
  song: SavedSong;
  playing: boolean;
  /** What is being heard now, in seconds into the song. */
  getPosition: () => number;
  format: NoteFormat;
}

/** The song's notes moving past in the chosen key, with the singer's own voice drawn over them. */
export function MelodyGraph({ song, playing, getPosition, format }: Props) {
  const { voiceDelayMs } = useProgress().settings.general;
  const canvas = useRef<HTMLCanvasElement>(null);
  const trail = useMemo(() => new VoiceTrail(), []);
  const live = useRef<Live | null>(null);
  const pipeline = useRef<PitchPipeline | null>(null);
  const [mic, setMic] = useState<'off' | 'starting' | 'on'>('off');
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const { notes, range, key, tuning = 0 } = song;
  // For the microphone and the animation, which run outside React.
  const now = useRef({ notes, range, key, tuning, format, voiceDelayMs, playing, getPosition });
  useEffect(() => {
    now.current = { notes, range, key, tuning, format, voiceDelayMs, playing, getPosition };
  });

  const session = useMemo(
    () =>
      new MicSession({
        onFrame: (frame) => {
          const { pitch } = pipeline.current?.process(frame) ?? {};
          if (!pitch?.active || pitch.inGrace || pitch.displayAbsCents === null) return;
          const s = now.current;
          const midi = hzToMidi(absCentsToHz(pitch.displayAbsCents)) - s.tuning;
          // How long ago this was sung.
          const ageSec = getAudioContext().currentTime - (frame.timestampMs - frame.windowMs / 2 - DISPLAY_MEDIAN_MS / 2) / 1000 + DEFAULT_INPUT_LATENCY_EST_SEC;
          const ms = 1000 * (s.getPosition() - ageSec);
          const expected = noteAt(s.notes, ms - s.voiceDelayMs);
          const placed = trail.place(midi, expected && expected.midi + s.key);
          live.current = { midi, placed, octave: trail.octave, at: performance.now() };
          if (s.playing && ms >= 0) trail.add(ms, placed - s.key);
        },
        onStop: (reason) => {
          setMic('off');
          live.current = null;
          if (reason === 'hidden') setMessage('The microphone stopped because the page went to the background.');
          else if (reason === 'track-ended') setMessage('The microphone was disconnected or taken by another app.');
        },
      }),
    [trail],
  );
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      session.stop('user');
    };
  }, [session]);

  const start = async (id = deviceId) => {
    setMic('starting');
    setMessage(null);
    try {
      const context = await resumeAudio();
      pipeline.current = new PitchPipeline({ sampleRate: context.sampleRate });
      await session.start({ context, deviceId: id || undefined });
      if (closed.current) return session.stop('user');
      setMic('on');
      setDevices(await listInputDevices().catch(() => []));
    } catch (err) {
      setMic('off');
      setMessage(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow microphone access for this site, then try again.'
          : `Could not start the microphone: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    let raf = 0;
    let width = 0;
    let height = 0;
    let colors = readColors(el);
    let drawn: unknown[] = [];
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      width = el.clientWidth;
      height = el.clientHeight;
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      colors = readColors(el);
      drawn = [];
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', resize);
    resize();

    const draw = () => {
      raf = requestAnimationFrame(draw);
      const s = now.current;
      if (!s.range || width === 0) return;
      // Nothing moves while paused, except the singer's own voice.
      const state = [s.getPosition(), s.notes, s.range, s.key, s.format.notation, s.format.saPc, s.voiceDelayMs];
      if (!live.current && state.every((v, i) => v === drawn[i])) return;
      drawn = state;
      const middle = (s.range.low + s.range.high) / 2;
      const span = Math.max(MIN_SPAN_SEMITONES, s.range.high - s.range.low + 4);
      const step = height / span;
      const y = (midi: number) => Math.max(3, Math.min(height - 3, height / 2 - (midi - middle) * step));
      const present = 1000 * s.getPosition();
      const perMs = width / (1000 * (PAST_SEC + AHEAD_SEC));
      const presentX = 1000 * PAST_SEC * perMs;
      const x = (ms: number) => presentX + (ms - present) * perMs;
      const from = present - 1000 * PAST_SEC;
      const to = present + 1000 * AHEAD_SEC;

      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = colors.grid;
      ctx.globalAlpha = 0.6;
      for (let m = Math.ceil(middle - span / 2); m <= middle + span / 2; m++) ctx.fillRect(0, Math.round(height / 2 - (m - middle) * step), width, 1);

      // The song's notes.
      const thick = Math.max(6, Math.min(16, step * 0.9));
      ctx.textBaseline = 'bottom';
      let labelEnd = -Infinity;
      for (let i = firstAtLeast(s.notes, from, (n) => n.endMs); i < s.notes.length && s.notes[i].startMs < to; i++) {
        const n = s.notes[i];
        if (n.other && (n.midi < middle - span / 2 || n.midi > middle + span / 2)) continue;
        const isNow = n.startMs <= present && present <= n.endMs;
        ctx.globalAlpha = n.other ? 0.25 : isNow ? 1 : 0.45;
        ctx.fillStyle = n.other ? colors.muted : colors.song;
        const left = x(n.startMs);
        ctx.beginPath();
        ctx.roundRect(left, y(n.midi) - thick / 2, Math.max(3, x(n.endMs) - left), thick, 4);
        ctx.fill();
        if (n.other) continue;
        const label = formatMidi(n.midi + s.key, s.format);
        const labelX = Math.max(3, left);
        if (labelX < labelEnd) continue;
        ctx.globalAlpha = 1;
        ctx.fillStyle = colors.text;
        ctx.font = `${isNow ? '700 ' : ''}12px system-ui, sans-serif`;
        ctx.fillText(label, labelX, Math.max(14, y(n.midi) - thick / 2 - 1));
        labelEnd = labelX + ctx.measureText(label).width + 5;
      }

      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.muted;
      ctx.fillRect(Math.round(presentX), 0, 1, height);

      // The singer's voice, in pieces of one colour.
      ctx.lineWidth = 3.5;
      ctx.lineJoin = ctx.lineCap = 'round';
      const { points } = trail;
      const colorOf = (ok: boolean | null) => (ok === null ? colors.muted : ok ? colors.right : colors.wrong);
      let color = '';
      let last: { ms: number; midi: number } | null = null;
      for (let i = firstAtLeast(points, from + s.voiceDelayMs, (p) => p.ms); i < points.length; i++) {
        const p = points[i];
        const ms = p.ms - s.voiceDelayMs;
        if (ms > present) break;
        const c = colorOf(matchesSong(s.notes, ms, p.midi));
        const joined = last !== null && p.ms - last.ms <= GAP_MS;
        if (!joined || c !== color) {
          if (color) ctx.stroke();
          ctx.beginPath();
          ctx.strokeStyle = color = c;
          if (joined) ctx.moveTo(x(last!.ms - s.voiceDelayMs), y(last!.midi));
          else ctx.moveTo(x(ms), y(p.midi));
        }
        ctx.lineTo(x(ms), y(p.midi));
        last = p;
      }
      if (color) ctx.stroke();

      const l = live.current;
      if (l && performance.now() - l.at < LINGER_MS) {
        ctx.fillStyle = colorOf(matchesSong(s.notes, present, l.placed - s.key));
        ctx.beginPath();
        ctx.arc(presentX, y(l.placed - s.key), 6, 0, 2 * Math.PI);
        ctx.fill();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      scheme.removeEventListener('change', resize);
    };
  }, [trail]);

  if (!range) return null;
  return (
    <figure className="melody" aria-label="The song’s notes and your voice">
      <canvas ref={canvas} className="melody-canvas" aria-hidden="true" data-testid="melody-graph" />
      <Readout live={live} now={now} micOn={mic === 'on'} active={playing || mic === 'on'} />
      <figcaption className="muted small">
        Bars are the song’s notes{key !== 0 && ' in your chosen key'}.
        {mic === 'on' && (
          <>
            {' '}
            The line is your voice: <span className="melody-key right">green</span> on the right note, <span className="melody-key wrong">orange</span> off it.
            Singing an octave higher or lower counts as the same note.
          </>
        )}
      </figcaption>
      <div className="actions">
        {mic === 'on' ? (
          <button className="button" onClick={() => session.stop('user')}>
            Stop microphone
          </button>
        ) : (
          <button className="button" onClick={() => void start()} disabled={mic === 'starting'}>
            {mic === 'starting' ? 'Starting…' : '🎤 Show my voice'}
          </button>
        )}
      </div>
      <p className="muted small">Use headphones, or the microphone hears the song as well as you. Your voice is not recorded.</p>
      {message && <p className="banner">{message}</p>}
      {mic === 'on' && (
        <details>
          <summary>Your line is early or late, or wrong microphone?</summary>
          <p className="muted small">Wireless headphones delay the sound. Sing along with a clear note, then move your line until it sits on the bars.</p>
          <div className="controls">
            <label className="field">
              <span className="field-label">
                Move my voice: {voiceDelayMs === 0 ? 'no change' : `${Math.abs(voiceDelayMs) / 1000} s ${voiceDelayMs > 0 ? 'earlier' : 'later'}`}
              </span>
              <input
                type="range"
                min={VOICE_DELAY_MIN_MS}
                max={VOICE_DELAY_MAX_MS}
                step={20}
                value={voiceDelayMs}
                onChange={(e) => progressStore.update((p) => withSettings(p, 'general', { voiceDelayMs: Number(e.target.value) }))}
              />
            </label>
            {devices.length > 1 && (
              <MicDevicePicker
                devices={devices}
                value={deviceId}
                onChange={(id) => {
                  setDeviceId(id);
                  void start(id);
                }}
              />
            )}
          </div>
        </details>
      )}
    </figure>
  );
}

interface Snapshot {
  notes: SavedSong['notes'];
  key: number;
  format: NoteFormat;
  getPosition: () => number;
}

/** The present note and what is being sung, in words. */
function Readout({ live, now, micOn, active }: { live: { current: Live | null }; now: { current: Snapshot }; micOn: boolean; active: boolean }) {
  const [text, setText] = useState({ song: '–', you: '–', hint: '' });
  useEffect(() => {
    const update = () => {
      const s = now.current;
      const expected = noteAt(s.notes, 1000 * s.getPosition());
      const l = live.current && performance.now() - live.current.at < LINGER_MS ? live.current : null;
      const next = {
        song: expected ? formatMidi(expected.midi + s.key, s.format) : '–',
        you: l ? formatMidi(Math.round(l.midi), s.format) : '–',
        hint: l && expected ? hintFor(l.placed - expected.midi - s.key, l.octave) : '',
      };
      setText((t) => (t.song === next.song && t.you === next.you && t.hint === next.hint ? t : next));
    };
    update();
    // Dragging the position while paused also changes the note.
    const id = setInterval(update, active ? 100 : 300);
    return () => clearInterval(id);
  }, [live, now, active]);

  return (
    <p className="melody-readout">
      <span>
        Song: <strong data-testid="melody-song">{text.song}</strong>
      </span>
      {micOn && (
        <span>
          You: <strong data-testid="melody-you">{text.you}</strong> <small data-testid="melody-hint">{text.hint}</small>
        </span>
      )}
    </p>
  );
}

function hintFor(off: number, octave: number): string {
  const size = Math.abs(off);
  const side = off < 0 ? 'low' : 'high';
  const how = size <= IN_TUNE_SEMITONES ? 'in tune' : size < 1.5 ? `a little ${side}` : `too ${side}`;
  if (octave === 0) return how;
  return `${how}, ${Math.abs(octave) === 12 ? 'an octave' : `${Math.abs(octave) / 12} octaves`} ${octave > 0 ? 'lower' : 'higher'}`;
}

function readColors(el: HTMLElement) {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { text: v('--text'), song: v('--accent'), muted: v('--muted'), grid: v('--border'), right: v('--ok'), wrong: v('--warn') };
}
