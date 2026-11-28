import { describe, expect, it } from 'vitest';
import { HoldScorer } from '../src/audio/scoringEngine';
import type { TrackedPitch } from '../src/audio/pitchTracker';

function p(t: number, partial: Partial<TrackedPitch>): TrackedPitch {
  return {
    timestampMs: t,
    active: true,
    inGrace: false,
    noteOnsetMs: 0,
    displayAbsCents: 0,
    scoringAbsCents: 0,
    settling: false,
    justSettled: false,
    ...partial,
  };
}

describe('HoldScorer', () => {
  it('classifies flat / in tune / sharp per tolerance tier', () => {
    const s = new HoldScorer({ targetAbsCents: 300, tolerance: 'pro', octaveAgnostic: false });
    expect(s.update(p(0, { scoringAbsCents: 289 })).status).toBe('flat');
    expect(s.update(p(10, { scoringAbsCents: 310 })).status).toBe('in-tune');
    expect(s.update(p(20, { scoringAbsCents: 311 })).status).toBe('sharp');
    s.configure({ tolerance: 'beginner' });
    expect(s.update(p(30, { scoringAbsCents: 329 })).status).toBe('in-tune');
  });

  it('folds octave errors last when octave-agnostic', () => {
    const s = new HoldScorer({ targetAbsCents: 0, tolerance: 'standard', octaveAgnostic: true });
    const r = s.update(p(0, { scoringAbsCents: -1205, displayAbsCents: 1190 }));
    expect(r.status).toBe('in-tune');
    expect(r.scoreErrorCents).toBeCloseTo(-5, 9);
    expect(r.displayErrorCents).toBeCloseTo(-10, 9);
    s.configure({ octaveAgnostic: false });
    expect(s.update(p(10, { scoringAbsCents: -1205 })).status).toBe('flat');
  });

  it('credits the settle window retroactively, then accumulates, and resets when leaving the zone', () => {
    const s = new HoldScorer({ targetAbsCents: 0 });
    s.update(p(0, { scoringAbsCents: null, settling: true }));
    expect(s.update(p(390, { scoringAbsCents: null, settling: true })).holdMs).toBe(0);
    expect(s.update(p(405, { justSettled: true, noteOnsetMs: 5 })).holdMs).toBe(400);
    expect(s.update(p(415, {})).holdMs).toBe(410);
    expect(s.update(p(425, { scoringAbsCents: 30 })).holdMs).toBe(0);
    expect(s.state.bestHoldMs).toBe(410);
  });

  it('freezes the timer during grace dropouts without crediting the gap', () => {
    const s = new HoldScorer({ targetAbsCents: 0 });
    s.update(p(0, {}));
    s.update(p(100, {}));
    expect(s.update(p(250, { inGrace: true })).holdMs).toBe(100);
    expect(s.update(p(260, {})).holdMs).toBe(110);
  });

  it('ends the streak on silence but keeps the best', () => {
    const s = new HoldScorer({ targetAbsCents: 0 });
    s.update(p(0, {}));
    s.update(p(1000, {}));
    const r = s.update(p(1010, { active: false, displayAbsCents: null, scoringAbsCents: null }));
    expect(r.status).toBe('silent');
    expect(r.holdMs).toBe(0);
    expect(r.bestHoldMs).toBe(1000);
  });

  it('strict mode scores the instantaneous pitch and ignores settling', () => {
    const s = new HoldScorer({ targetAbsCents: 0, strict: true });
    expect(s.update(p(0, { scoringAbsCents: null, settling: true, displayAbsCents: 5 })).status).toBe('in-tune');
    expect(s.update(p(10, { scoringAbsCents: null, settling: true, displayAbsCents: 25 })).status).toBe('sharp');
  });
});
