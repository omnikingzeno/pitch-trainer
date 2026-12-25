/**
 * Plays a song's separate tracks in step, with their own volumes and in any key.
 *
 *   band  ─┬─ key shifter ─┬─ music volume ─┬─ out
 *          └─ plain delay ─┘                │
 *   drums ─── plain delay ──────────────────┤   (drums sound wrong when shifted)
 *   voice ─┬─ key shifter ─┬─ voice volume ─┘
 *          └─ plain delay ─┘
 *
 * The shifter takes a fixed time to work, so everything else is delayed by the
 * same amount. In the original key only the plain, untouched path is heard.
 *
 * A whole decoded song would take hundreds of megabytes, so the tracks are read
 * from their files a few seconds at a time and joined without a gap.
 */
import createStretch, { type StretchNode } from 'signalsmith-stretch';
import stretchUrl from 'signalsmith-stretch?url';
import type { SavedTracks } from '../state/songStore';
import { interleave } from './stereoWav';
import { readTrack, trackFrames, trackRate, type Track } from './track';

/** Seconds of audio per read, and how far ahead of playback to read. */
const CHUNK_SEC = 4;
const AHEAD_SEC = 10;
const FEED_EVERY_MS = 500;
const FADE_SEC = 0.03;

function glide(param: AudioParam, value: number, ctx: BaseAudioContext): void {
  param.cancelScheduledValues(ctx.currentTime);
  param.setTargetAtTime(value, ctx.currentTime, FADE_SEC / 3);
}

function plainDelay(ctx: BaseAudioContext, seconds: number): DelayNode {
  const delay = ctx.createDelay(1);
  delay.delayTime.value = seconds;
  return delay;
}

/** One track's input, with a shifted and an untouched path to `out`. */
class KeyShifter {
  readonly input: GainNode;
  private readonly wet: GainNode;
  private readonly dry: GainNode;

  private constructor(
    private readonly ctx: BaseAudioContext,
    private readonly node: StretchNode,
    readonly latency: number,
    private readonly keepFormants: boolean,
    out: AudioNode,
  ) {
    this.input = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.wet = new GainNode(ctx, { gain: 0 });
    this.dry = new GainNode(ctx, { gain: 1 });
    this.input.connect(node).connect(this.wet).connect(out);
    this.input.connect(plainDelay(ctx, latency)).connect(this.dry).connect(out);
  }

  static async create(ctx: BaseAudioContext, out: AudioNode, keepFormants: boolean): Promise<KeyShifter> {
    // Load the library's file as published: its default builds the worklet
    // from its own source text, which a bundler may have rewritten.
    createStretch.moduleUrl = stretchUrl;
    const node = await createStretch(ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    return new KeyShifter(ctx, node, await node.latency(), keepFormants, out);
  }

  /** Resolves once the shifter has the new key. */
  async setKey(semitones: number, immediately = false): Promise<void> {
    const shifted = semitones !== 0;
    // formantCompensation keeps a voice sounding like the same person.
    await this.node.schedule({ active: shifted, semitones, formantCompensation: this.keepFormants });
    if (immediately) {
      this.wet.gain.value = shifted ? 1 : 0;
      this.dry.gain.value = shifted ? 0 : 1;
    } else {
      glide(this.wet.gain, shifted ? 1 : 0, this.ctx);
      glide(this.dry.gain, shifted ? 0 : 1, this.ctx);
    }
  }

  dispose(): void {
    this.input.disconnect();
    this.node.disconnect();
    this.wet.disconnect();
    this.dry.disconnect();
  }
}

export class SongPlayer {
  readonly duration: number;
  onEnded: (() => void) | null = null;

  private sources = new Set<AudioBufferSourceNode>();
  /** When `offset` starts to sound, before the shifter's delay; null while the first chunk is read. */
  private startedAt: number | null = null;
  private feeder: ReturnType<typeof setInterval> | undefined;
  /** Changes whenever playback stops or jumps, so that late reads are dropped. */
  private take = 0;
  private offset = 0;
  private isPlaying = false;

  private constructor(
    private readonly ctx: AudioContext,
    private readonly tracks: SavedTracks,
    private readonly out: GainNode,
    private readonly music: GainNode,
    private readonly voice: GainNode,
    private readonly band: KeyShifter,
    private readonly singer: KeyShifter,
    private readonly drums: DelayNode,
  ) {
    this.duration = trackFrames(tracks.band) / ctx.sampleRate;
  }

  /** Call from a tap or click. */
  static async create(tracks: SavedTracks): Promise<SongPlayer> {
    // At the tracks' own rate, chunks line up to the sample.
    const ctx = new AudioContext({ sampleRate: trackRate(tracks.band) });
    void ctx.resume();
    try {
      return await SongPlayer.connect(ctx, tracks);
    } catch (err) {
      void ctx.close();
      throw err;
    }
  }

  private static async connect(ctx: AudioContext, tracks: SavedTracks): Promise<SongPlayer> {
    const out = new GainNode(ctx, { gain: 0 });
    out.connect(ctx.destination);
    const music = new GainNode(ctx);
    const voice = new GainNode(ctx);
    music.connect(out);
    voice.connect(out);
    const [band, singer] = await Promise.all([KeyShifter.create(ctx, music, false), KeyShifter.create(ctx, voice, true)]);
    const drums = plainDelay(ctx, band.latency);
    drums.connect(music);
    return new SongPlayer(ctx, tracks, out, music, voice, band, singer, drums);
  }

  get playing(): boolean {
    return this.isPlaying;
  }

  /** What is being heard now, in seconds into the song. */
  get position(): number {
    if (!this.isPlaying || this.startedAt === null) return this.offset;
    // Sound takes a while to reach the ears, above all with wireless headphones. Not every browser says how long.
    const heard = this.ctx.currentTime - this.startedAt - this.band.latency - (this.ctx.outputLatency || 0);
    return Math.min(this.duration, this.offset + Math.max(0, heard));
  }

  play(): void {
    if (this.isPlaying) return;
    void this.ctx.resume();
    if (this.offset >= this.duration - 0.05) this.offset = 0;
    this.isPlaying = true;
    this.start();
    glide(this.out.gain, 1, this.ctx);
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.offset = this.position;
    this.isPlaying = false;
    glide(this.out.gain, 0, this.ctx);
    this.stop();
  }

  seek(seconds: number): void {
    this.offset = Math.max(0, Math.min(this.duration, seconds));
    if (!this.isPlaying) return;
    this.stop();
    this.start();
  }

  setMusicVolume(v: number): void {
    glide(this.music.gain, v, this.ctx);
  }

  setVoiceVolume(v: number): void {
    glide(this.voice.gain, v, this.ctx);
  }

  async setKey(semitones: number): Promise<void> {
    await Promise.all([this.band.setKey(semitones), this.singer.setKey(semitones)]);
  }

  dispose(): void {
    this.onEnded = null;
    this.stop();
    this.isPlaying = false;
    this.band.dispose();
    this.singer.dispose();
    this.drums.disconnect();
    this.out.disconnect();
    void this.ctx.close();
  }

  private start(): void {
    const take = ++this.take;
    const { ctx, tracks } = this;
    const rate = ctx.sampleRate;
    const total = trackFrames(tracks.band);
    const inputs: [Track, AudioNode][] = [
      [tracks.band, this.band.input],
      [tracks.voice, this.singer.input],
    ];
    if (tracks.drums) inputs.push([tracks.drums, this.drums]);

    const from = Math.floor(this.offset * rate);
    let next = from;
    let reading = false;
    const feed = async () => {
      if (reading) return;
      reading = true;
      try {
        while (take === this.take && next < total) {
          const heardUpTo = this.startedAt === null ? 0 : ctx.currentTime - this.startedAt;
          if ((next - from) / rate > heardUpTo + AHEAD_SEC) break;
          const frames = Math.min(CHUNK_SEC * rate, total - next);
          const buffers = await Promise.all(inputs.map(([file]) => readTrack(file, next, frames)));
          if (take !== this.take) return;
          // On a whole sample, so that every chunk starts on one too.
          this.startedAt ??= Math.ceil((ctx.currentTime + 0.05) * rate) / rate;
          const at = this.startedAt + (next - from) / rate;
          // If reading was too slow, skip what should already have been heard.
          const late = Math.max(0, ctx.currentTime - at);
          for (const [i, buffer] of buffers.entries()) {
            const source = new AudioBufferSourceNode(ctx, { buffer });
            source.connect(inputs[i][1]);
            source.start(at + late, late);
            source.onended = () => {
              source.disconnect();
              this.sources.delete(source);
            };
            this.sources.add(source);
          }
          next += frames;
        }
        if (take !== this.take) return;
        const left = this.startedAt === null ? 0 : this.startedAt + (total - from) / rate + this.band.latency - ctx.currentTime;
        if (next >= total && left <= 0) this.finish();
      } catch {
        if (take === this.take) this.finish(); // the file can no longer be read
      } finally {
        reading = false;
      }
    };
    this.feeder = setInterval(() => void feed(), FEED_EVERY_MS);
    void feed();
  }

  private finish(): void {
    this.stop();
    this.offset = this.duration;
    this.isPlaying = false;
    this.onEnded?.();
  }

  private stop(): void {
    this.take++;
    clearInterval(this.feeder);
    this.startedAt = null;
    for (const s of this.sources) {
      s.onended = null;
      s.stop();
      s.disconnect();
    }
    this.sources.clear();
  }
}

/** The music (without the voice) in another key, as interleaved 16-bit stereo. */
export async function renderMusic(tracks: Pick<SavedTracks, 'band' | 'drums'>, semitones: number): Promise<Int16Array<ArrayBuffer>> {
  const rate = trackRate(tracks.band);
  const length = trackFrames(tracks.band);
  // One extra second holds the shifter's delay, which is cut off again below.
  const ctx = new OfflineAudioContext(2, length + rate, rate);
  const shifter = await KeyShifter.create(ctx, ctx.destination, false);
  await shifter.setKey(semitones, true);
  const start = async (file: Track, to: AudioNode) => {
    const source = new AudioBufferSourceNode(ctx, { buffer: await readTrack(file) });
    source.connect(to);
    source.start(0);
  };
  await start(tracks.band, shifter.input);
  if (tracks.drums) {
    const delay = plainDelay(ctx, shifter.latency);
    delay.connect(ctx.destination);
    await start(tracks.drums, delay);
  }
  const rendered = await ctx.startRendering();
  const skip = Math.round(shifter.latency * rate);
  const channel = (c: number) => rendered.getChannelData(c).subarray(skip, skip + length);
  return interleave(channel(0), channel(1));
}
