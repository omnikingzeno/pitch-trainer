import { afterEach, describe, expect, it, vi } from 'vitest';
import { compress, likeness, measureDelay, packetFrames, readOpus } from '../src/audio/opus';
import { framesAt48, resampleTo48 } from '../src/audio/resample48';

/**
 * Stand-ins for a browser's encoder and decoder. Packets hold plain samples
 * behind a real Opus first byte; the rest differs between browsers.
 */
function fakeBrowser({ packet, delay, trims = 0, volume = 1, lastPacket = packet }: { packet: 480 | 960 | 1920; delay: number; trims?: number; volume?: number; lastPacket?: 480 | 960 | 1920 }) {
  const toc = { 480: 0, 960: 1, 1920: 2 }; // SILK 10, 20, 40 ms
  class FakeAudioData {
    readonly numberOfChannels = 2;
    readonly numberOfFrames: number;
    readonly data: Float32Array;
    constructor(o: { numberOfFrames: number; data: Float32Array }) {
      this.numberOfFrames = o.numberOfFrames;
      this.data = o.data;
    }
    copyTo(to: Float32Array, { planeIndex }: { planeIndex: number }) {
      to.set(this.data.subarray(planeIndex * this.numberOfFrames, (planeIndex + 1) * this.numberOfFrames));
    }
    close() {}
  }
  class Chunk {
    readonly byteLength: number;
    readonly bytes: Uint8Array;
    readonly duration = null;
    constructor({ data }: { data: Uint8Array }) {
      this.bytes = data.slice();
      this.byteLength = data.length;
    }
    copyTo(to: Uint8Array) {
      to.set(this.bytes);
    }
  }
  class Encoder {
    state = 'configured';
    encodeQueueSize = 0;
    private readonly queue: number[][] = [Array(delay).fill(0), Array(delay).fill(0)];
    constructor(private readonly on: { output(c: Chunk): void }) {}
    configure() {}
    encode(a: FakeAudioData) {
      for (const c of [0, 1]) for (const x of a.data.subarray(c * a.numberOfFrames, (c + 1) * a.numberOfFrames)) this.queue[c].push(x * volume);
      while (this.queue[0].length >= packet) this.emit(packet);
    }
    async flush() {
      if (lastPacket !== packet) this.emit(lastPacket);
    }
    close() {}
    private emit(n: 480 | 960 | 1920) {
      const samples = Float32Array.from([0, 1].flatMap((c) => this.queue[c].splice(0, n).concat(Array(n).fill(0)).slice(0, n)));
      const bytes = new Uint8Array(1 + samples.byteLength);
      bytes[0] = toc[n] << 3;
      bytes.set(new Uint8Array(samples.buffer), 1);
      this.on.output(new Chunk({ data: bytes }));
    }
  }
  class Decoder {
    state = 'configured';
    private left = trims;
    constructor(private readonly on: { output(a: FakeAudioData): void }) {}
    configure() {}
    decode(c: Chunk) {
      const both = new Float32Array(c.bytes.slice(1).buffer);
      const n = both.length / 2;
      const skip = Math.min(n, this.left);
      this.left -= skip;
      this.on.output(new FakeAudioData({ numberOfFrames: n - skip, data: Float32Array.from([...both.subarray(skip, n), ...both.subarray(n + skip)]) }));
    }
    async flush() {}
    close() {}
  }
  vi.stubGlobal('AudioData', FakeAudioData);
  vi.stubGlobal('EncodedAudioChunk', Chunk);
  vi.stubGlobal('AudioEncoder', Encoder);
  vi.stubGlobal('AudioDecoder', Decoder);
}

/** 1.5 s that never repeats, different left and right. */
const song = Int16Array.from({ length: 2 * 66150 }, (_, i) => Math.round(9000 * Math.sin((i >> 1) ** 1.6 / (i % 2 ? 900 : 700))));

afterEach(() => vi.unstubAllGlobals());

describe('compressing tracks', () => {
  it('reads the length of a packet from its first bytes', () => {
    const frames = (...bytes: number[]) => packetFrames(Uint8Array.from(bytes));
    expect(frames(31 << 3)).toBe(960); // CELT, 20 ms
    expect(frames(30 << 3)).toBe(480);
    expect(frames(3 << 3)).toBe(2880); // SILK, 60 ms
    expect(frames((13 << 3) | 1)).toBe(1920); // hybrid, two of 20 ms
    expect(frames((31 << 3) | 3, 3)).toBe(2880); // three of 20 ms
  });

  it.each([
    ['as in Chrome', { packet: 960, delay: 312 }],
    ['with shorter packets', { packet: 480, delay: 312 }],
    ['with longer packets and no delay', { packet: 1920, delay: 0 }],
    ['with a decoder that drops its first frames', { packet: 960, delay: 312, trims: 312 }],
  ] as const)('gives back the same audio in time, %s', async (_, browser) => {
    fakeBrowser(browser);
    const delay = await measureDelay();
    expect(delay).toBe(browser.delay);
    const track = await compress(song, delay);
    expect(track).toMatchObject({ frames: framesAt48(66150), packet: browser.packet });
    for (const [start, count] of [[0, 2000], [30_001, 5000], [track.frames - 1000, 1000]]) {
      // A decoder that drops its beginning has nothing to give for the song's first milliseconds.
      const from = start === 0 ? 400 : start;
      expect(likeness(await readOpus(track, from, count), resampleTo48(song, from, count)), `from ${from}`).toBeGreaterThan(0.9999);
    }
  });

  it('refuses results that are not the original', async () => {
    fakeBrowser({ packet: 960, delay: 312, volume: 0.4 });
    await expect(compress(song, 312)).rejects.toThrow('does not match');
    fakeBrowser({ packet: 960, delay: 312 });
    await expect(compress(song, 1312)).rejects.toThrow('does not match');
    fakeBrowser({ packet: 960, delay: 312, lastPacket: 480 });
    await expect(compress(song, 312)).rejects.toThrow('different lengths: 960, 480');
  });
});
