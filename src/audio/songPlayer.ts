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
 */
import createStretch, { type StretchNode } from 'signalsmith-stretch';
import stretchUrl from 'signalsmith-stretch?url';

export interface SongTracks {
  voice: AudioBuffer;
  /** Null when the music came as one track; then all of it is shifted. */
  drums: AudioBuffer | null;
  band: AudioBuffer;
}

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

  private sources: AudioBufferSourceNode[] = [];
  private startedAt = 0;
  private offset = 0;
  private isPlaying = false;

  private constructor(
    private readonly ctx: AudioContext,
    private readonly tracks: SongTracks,
    private readonly out: GainNode,
    private readonly music: GainNode,
    private readonly voice: GainNode,
    private readonly band: KeyShifter,
    private readonly singer: KeyShifter,
    private readonly drums: DelayNode,
  ) {
    this.duration = tracks.band.duration;
  }

  static async create(ctx: AudioContext, tracks: SongTracks): Promise<SongPlayer> {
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
    if (!this.isPlaying) return this.offset;
    const heard = this.ctx.currentTime - this.startedAt - this.band.latency;
    return Math.min(this.duration, this.offset + Math.max(0, heard));
  }

  play(): void {
    if (this.isPlaying) return;
    if (this.offset >= this.duration - 0.05) this.offset = 0;
    this.startSources();
    this.isPlaying = true;
    glide(this.out.gain, 1, this.ctx);
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.offset = this.position;
    this.isPlaying = false;
    glide(this.out.gain, 0, this.ctx);
    this.stopSources();
  }

  seek(seconds: number): void {
    this.offset = Math.max(0, Math.min(this.duration, seconds));
    if (!this.isPlaying) return;
    this.stopSources();
    this.startSources();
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
    this.stopSources();
    this.isPlaying = false;
    this.band.dispose();
    this.singer.dispose();
    this.drums.disconnect();
    this.out.disconnect();
  }

  private startSources(): void {
    const { voice, drums, band } = this.tracks;
    const when = this.ctx.currentTime + 0.02;
    const start = (buffer: AudioBuffer, to: AudioNode) => {
      const source = new AudioBufferSourceNode(this.ctx, { buffer });
      source.connect(to);
      source.start(when, this.offset);
      return source;
    };
    this.sources = [start(band, this.band.input), start(voice, this.singer.input)];
    if (drums) this.sources.push(start(drums, this.drums));
    this.startedAt = when;
    const first = this.sources[0];
    first.onended = () => {
      if (this.sources[0] !== first) return; // stopped by a pause or a seek
      // Let the delayed end of the song play out.
      setTimeout(() => {
        if (this.sources[0] !== first) return;
        this.sources = [];
        this.offset = this.duration;
        this.isPlaying = false;
        this.onEnded?.();
      }, this.band.latency * 1000);
    };
  }

  private stopSources(): void {
    const old = this.sources;
    this.sources = [];
    for (const s of old) {
      s.stop();
      s.disconnect();
    }
  }
}

/** The music (without the voice) in another key, as fast as the device can compute it. */
export async function renderMusic(tracks: Pick<SongTracks, 'band' | 'drums'>, semitones: number): Promise<AudioBuffer> {
  const { band, drums } = tracks;
  const rate = band.sampleRate;
  // One extra second holds the shifter's delay, which is cut off again below.
  const ctx = new OfflineAudioContext(2, band.length + rate, rate);
  const shifter = await KeyShifter.create(ctx, ctx.destination, false);
  await shifter.setKey(semitones, true);
  const start = (buffer: AudioBuffer, to: AudioNode) => {
    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(to);
    source.start(0);
  };
  start(band, shifter.input);
  if (drums) {
    const delay = plainDelay(ctx, shifter.latency);
    delay.connect(ctx.destination);
    start(drums, delay);
  }
  const rendered = await ctx.startRendering();
  const skip = Math.round(shifter.latency * rate);
  const out = new AudioBuffer({ length: band.length, numberOfChannels: 2, sampleRate: rate });
  for (let c = 0; c < 2; c++) out.copyToChannel(rendered.getChannelData(c).subarray(skip, skip + band.length), c);
  return out;
}
