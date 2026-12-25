/**
 * Compressing tracks with the browser's own Opus encoder, about ten times
 * smaller than WAV, in a form that can be read from any point.
 *
 * Browsers differ in small ways here, so nothing is taken on trust: the delay
 * is measured, and every track is decoded again and compared with the original.
 */
import { framesAt48, resampleTo48 } from './resample48';

export interface OpusTrack {
  codec: 'opus';
  /** Length in frames at OPUS_RATE. */
  frames: number;
  /** Frames the decoder puts out before the track begins. */
  delay: number;
  /** Frames in each packet; 960 if missing. */
  packet?: number;
  /** Bytes in each packet, which `data` holds one after another. */
  sizes: Uint16Array<ArrayBuffer>;
  data: ArrayBuffer;
}

export const OPUS_RATE = 48000;
const BITRATE = 160_000;
/** What is asked for: 20 ms. A browser may choose another length. */
const PACKET = 960;
/** A decoder starting mid-track needs a moment (0.2 s) before it is exact. */
const WARM_UP = 9600;
/** Silence after the end, longer than any encoder's delay. */
const TAIL = 5760;
const TIMEOUT_MS = 20_000;

const CONFIG = { codec: 'opus', sampleRate: OPUS_RATE, numberOfChannels: 2 };
const ENCODER = { ...CONFIG, bitrate: BITRATE, opus: { frameDuration: 20_000 } } as AudioEncoderConfig;

type Planar = [Float32Array, Float32Array];

export async function canCompress(): Promise<boolean> {
  try {
    return (await AudioEncoder.isConfigSupported(ENCODER)).supported === true && (await AudioDecoder.isConfigSupported(CONFIG)).supported === true;
  } catch {
    return false;
  }
}

/** Length of an Opus packet in frames at 48 kHz, from its first bytes (RFC 6716, section 3.1). */
export function packetFrames(packet: Uint8Array): number {
  const config = packet[0] >> 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3] : config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3];
  const code = packet[0] & 3;
  return frame * (code === 0 ? 1 : code < 3 ? 2 : packet[1] & 63);
}

function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The browser’s audio compression stopped responding.')), TIMEOUT_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Encode `total` frames, asked for one second at a time. */
async function encode(total: number, read: (start: number, count: number) => Planar): Promise<Pick<OpusTrack, 'packet' | 'sizes' | 'data'>> {
  const packets: Uint8Array<ArrayBuffer>[] = [];
  let failed: unknown = null;
  const encoder = new AudioEncoder({
    output: (chunk) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      packets.push(bytes);
    },
    error: (err) => {
      failed = err;
    },
  });
  try {
    encoder.configure(ENCODER);
    const padded = Math.ceil((total + TAIL) / PACKET) * PACKET;
    for (let at = 0; at < padded; at += OPUS_RATE) {
      const count = Math.min(OPUS_RATE, padded - at);
      const [left, right] = read(at, count);
      const data = new Float32Array(2 * count);
      data.set(left);
      data.set(right, count);
      const audio = new AudioData({ format: 'f32-planar', sampleRate: OPUS_RATE, numberOfFrames: count, numberOfChannels: 2, timestamp: Math.round((at / OPUS_RATE) * 1e6), data });
      encoder.encode(audio);
      audio.close();
      // Don't let a whole song queue up.
      const waitUntil = performance.now() + TIMEOUT_MS;
      while (encoder.encodeQueueSize > 4 && !failed) {
        if (performance.now() > waitUntil) throw new Error('The browser’s audio compression stopped responding.');
        await new Promise((r) => setTimeout(r, 2));
      }
      if (failed) throw failed;
    }
    await inTime(encoder.flush());
    if (failed) throw failed;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  const lengths = [...new Set(packets.map(packetFrames))];
  if (lengths.length !== 1) throw new Error(`Packets of different lengths: ${lengths.join(', ')}.`);
  const data = new Uint8Array(packets.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of packets) {
    data.set(p, at);
    at += p.length;
  }
  return { packet: lengths[0], sizes: Uint16Array.from(packets, (p) => p.length), data: data.buffer };
}

/** `count` frames from `start`; silence beyond the ends. */
export async function readOpus(track: OpusTrack, start: number, count: number): Promise<Planar> {
  const { packet = PACKET, sizes, data } = track;
  const out: Planar = [new Float32Array(count), new Float32Array(count)];
  const from = start + track.delay;
  const first = Math.max(0, Math.floor((from - WARM_UP) / packet));
  const last = Math.min(sizes.length, Math.ceil((from + count) / packet));
  if (first >= last) return out;

  let failed: unknown = null;
  const heard: Planar[] = [];
  const decoder = new AudioDecoder({
    output: (audio) => {
      heard.push(
        out.map((_, c) => {
          const samples = new Float32Array(audio.numberOfFrames);
          audio.copyTo(samples, { planeIndex: Math.min(c, audio.numberOfChannels - 1), format: 'f32-planar' });
          return samples;
        }) as Planar,
      );
      audio.close();
    },
    error: (err) => {
      failed = err;
    },
  });
  try {
    decoder.configure(CONFIG);
    let offset = 0;
    for (let i = 0; i < first; i++) offset += sizes[i];
    for (let i = first; i < last; i++) {
      decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((i * packet * 1e6) / OPUS_RATE), data: new Uint8Array(data, offset, sizes[i]) }));
      offset += sizes[i];
    }
    await inTime(decoder.flush());
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
  if (failed) throw failed;
  // Some decoders leave out their first few milliseconds, so count back from the end.
  const got = heard.reduce((n, [left]) => n + left.length, 0);
  const missing = (last - first) * packet - got;
  if (missing < 0 || missing > TAIL) throw new Error(`The browser decoded ${got} frames instead of ${got + missing}.`);
  let at = first * packet + missing;
  for (const part of heard) {
    const frames = part[0].length;
    const skip = Math.max(0, from - at);
    const end = Math.min(frames, from + count - at);
    if (end > skip) for (const [c, channel] of out.entries()) channel.set(part[c].subarray(skip, end), at + skip - from);
    at += frames;
  }
  return out;
}

/** How alike two recordings are: 1 for the same, 0 for unrelated. */
export function likeness(a: Planar, b: Planar): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < a[c].length; i++) {
      ab += a[c][i] * b[c][i];
      aa += a[c][i] ** 2;
      bb += b[c][i] ** 2;
    }
  }
  // Unlike a plain correlation, this also drops when the volume differs.
  return aa + bb === 0 ? 1 : (2 * ab) / (aa + bb);
}

/** Find this browser's delay by sending noise through the encoder and decoder. */
export async function measureDelay(): Promise<number> {
  let seed = 1;
  const noise = Float32Array.from({ length: OPUS_RATE }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5);
  const block = (start: number, count: number) => Float32Array.from({ length: count }, (_, i) => noise[start + i] ?? 0);
  const coded = await encode(noise.length, (s, n) => [block(s, n), block(s, n)]);
  const [heard] = await readOpus({ codec: 'opus', frames: noise.length, delay: 0, ...coded }, 0, noise.length);
  let best = 0;
  let most = 0;
  for (let delay = 0; delay < TAIL; delay++) {
    let sum = 0;
    for (let i = 20_000; i < 28_000; i++) sum += noise[i] * heard[i + delay];
    if (sum > most) {
      most = sum;
      best = delay;
    }
  }
  return best;
}

/** Below this, something other than ordinary compression loss has happened. */
const MIN_LIKENESS = 0.9;
/** Too quiet to compare. */
const SILENT_RMS = 1e-3;

/** Compress interleaved 16-bit stereo at 44.1 kHz. Throws if the result does not sound like the original. */
export async function compress(song: Int16Array, delay: number, onProgress: (fraction: number) => void = () => {}): Promise<OpusTrack> {
  const frames = framesAt48(song.length / 2);
  let loudest: { at: number; energy: number; audio: Planar } | null = null;
  const coded = await encode(frames, (at, count) => {
    const audio = resampleTo48(song, at, count);
    const energy = audio.reduce((sum, c) => sum + c.reduce((s, x) => s + x * x, 0), 0);
    if (!loudest || energy > loudest.energy) loudest = { at, energy, audio };
    onProgress(Math.min(1, (at + count) / frames));
    return audio;
  });
  const track: OpusTrack = { codec: 'opus', frames, delay, ...coded };
  const { at, energy, audio } = loudest! as { at: number; energy: number; audio: Planar };
  const count = audio[0].length;
  const heard = await readOpus(track, at, count);
  if (energy / (2 * count) > SILENT_RMS ** 2 && !(likeness(audio, heard) >= MIN_LIKENESS)) throw new Error('The compressed track does not match the original.');
  await readOpus(track, Math.max(0, frames - PACKET), PACKET); // and the end is there
  return track;
}
