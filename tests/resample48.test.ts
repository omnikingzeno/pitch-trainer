import { describe, expect, it } from 'vitest';
import { framesAt48, resampleTo48 } from '../src/audio/resample48';

const tone = (hz: number, rate: number, i: number) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate);
/** One second, with different tones left and right. */
const song = Int16Array.from({ length: 2 * 44100 }, (_, i) => Math.round(32767 * tone(i % 2 ? 9000 : 440, 44100, i >> 1)));

describe('resampleTo48', () => {
  it('keeps pitch, level, timing and channels', () => {
    const [left, right] = resampleTo48(song, 1000, 40_000);
    for (const [hz, heard] of [[440, left], [9000, right]] as const) {
      let error = 0;
      let signal = 0;
      heard.forEach((x, i) => {
        const want = tone(hz, 48000, 1000 + i);
        signal += want ** 2;
        error += (x - want) ** 2;
      });
      expect(10 * Math.log10(signal / error), `${hz} Hz`).toBeGreaterThan(60);
    }
  });

  it('gives the same audio however it is divided, and silence past the end', () => {
    expect(framesAt48(44100)).toBe(48000);
    const [whole] = resampleTo48(song, 0, 48100);
    const [part] = resampleTo48(song, 12_345, 500);
    expect([...part]).toEqual([...whole.subarray(12_345, 12_845)]);
    expect(whole.subarray(48_050).every((x) => x === 0)).toBe(true);
  });
});
