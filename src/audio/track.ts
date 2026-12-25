/** One saved track: a WAV file at SONG_SAMPLE_RATE, or a compressed track. */
import { SONG_SAMPLE_RATE } from '../separation/demucs';
import { OPUS_RATE, readOpus, type OpusTrack } from './opus';
import { decodeStereoWav, encodeStereoWav, framesInWav, interleave, readStereoWav } from './stereoWav';

export type Track = Blob | OpusTrack;

export const trackRate = (t: Track) => (t instanceof Blob ? SONG_SAMPLE_RATE : OPUS_RATE);
export const trackFrames = (t: Track) => (t instanceof Blob ? framesInWav(t) : t.frames);
export const trackBytes = (t: Track) => (t instanceof Blob ? t.size : t.data.byteLength + t.sizes.byteLength);

/** Part of a track, ready to play. */
export async function readTrack(t: Track, start = 0, frames = trackFrames(t) - start): Promise<AudioBuffer> {
  if (t instanceof Blob) return decodeStereoWav(t, SONG_SAMPLE_RATE, start, frames);
  const buffer = new AudioBuffer({ length: Math.max(1, frames), numberOfChannels: 2, sampleRate: OPUS_RATE });
  for (const [c, samples] of (await readOpus(t, start, frames)).entries()) buffer.getChannelData(c).set(samples);
  return buffer;
}

/** A whole track as interleaved 16-bit stereo. */
export async function trackSamples(t: Track): Promise<Int16Array<ArrayBuffer>> {
  if (t instanceof Blob) return readStereoWav(t);
  const out = new Int16Array(2 * t.frames);
  const step = 10 * OPUS_RATE;
  for (let at = 0; at < t.frames; at += step) out.set(interleave(...(await readOpus(t, at, Math.min(step, t.frames - at)))), 2 * at);
  return out;
}

export async function trackWav(t: Track): Promise<Blob> {
  return t instanceof Blob ? t : encodeStereoWav(await trackSamples(t), OPUS_RATE);
}
