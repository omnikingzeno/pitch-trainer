/** 16-bit stereo WAV files, kept as interleaved samples to avoid extra copies of whole songs. */

const HEADER_BYTES = 44;

export function encodeStereoWav(interleaved: Int16Array<ArrayBuffer>, sampleRate: number): Blob {
  const header = new DataView(new ArrayBuffer(HEADER_BYTES));
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) header.setUint8(at + i, s.charCodeAt(i));
  };
  const bytes = interleaved.byteLength;
  text(0, 'RIFF');
  header.setUint32(4, 36 + bytes, true);
  text(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 2, true); // channels
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 4, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  text(36, 'data');
  header.setUint32(40, bytes, true);
  return new Blob([header, interleaved], { type: 'audio/wav' });
}

/** Samples of a file made by encodeStereoWav, interleaved; all of them, or `frames` from `start`. */
export async function readStereoWav(wav: Blob, start = 0, frames = Infinity): Promise<Int16Array<ArrayBuffer>> {
  const from = HEADER_BYTES + start * 4;
  return new Int16Array(await wav.slice(from, Math.min(wav.size, from + frames * 4)).arrayBuffer());
}

export const framesInWav = (wav: Blob) => Math.max(0, Math.floor((wav.size - HEADER_BYTES) / 4));

/** The same as a playable buffer. */
export async function decodeStereoWav(wav: Blob, sampleRate: number, start = 0, frames = Infinity): Promise<AudioBuffer> {
  const samples = await readStereoWav(wav, start, frames);
  const buffer = new AudioBuffer({ length: Math.max(1, samples.length / 2), numberOfChannels: 2, sampleRate });
  for (let c = 0; c < 2; c++) {
    const out = buffer.getChannelData(c);
    for (let i = 0; 2 * i < samples.length; i++) out[i] = samples[2 * i + c] / 32767;
  }
  return buffer;
}

export function interleave(left: Float32Array, right: Float32Array, gain = 1): Int16Array<ArrayBuffer> {
  const out = new Int16Array(left.length * 2);
  for (let i = 0; i < left.length; i++) {
    out[2 * i] = Math.round(Math.max(-1, Math.min(1, left[i] * gain)) * 32767);
    out[2 * i + 1] = Math.round(Math.max(-1, Math.min(1, right[i] * gain)) * 32767);
  }
  return out;
}
