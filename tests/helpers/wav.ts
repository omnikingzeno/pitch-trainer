import { readFileSync } from 'node:fs';

export interface DecodedWav {
  sampleRate: number;
  /** First channel (or the mono channel) as float32 in [-1, 1]. */
  samples: Float32Array;
}

/** Decode a PCM16 / PCM24 / float32 RIFF WAV (first channel only). */
export function readWav(path: string): DecodedWav {
  const buf = readFileSync(path);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${path}: not a RIFF/WAVE file`);
  }
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let data: Buffer | null = null;
  for (let p = 12; p + 8 <= buf.length; ) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    const body = p + 8;
    if (id === 'fmt ') {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
      if (format === 0xfffe) format = buf.readUInt16LE(body + 24); // WAVE_FORMAT_EXTENSIBLE sub-format
    } else if (id === 'data') {
      data = buf.subarray(body, Math.min(body + size, buf.length));
    }
    p = body + size + (size & 1);
  }
  if (!data || !sampleRate || !channels) throw new Error(`${path}: missing fmt or data chunk`);

  const bytes = bits / 8;
  const frame = bytes * channels;
  const n = Math.floor(data.length / frame);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * frame;
    if (format === 1 && bits === 16) samples[i] = data.readInt16LE(o) / 32768;
    else if (format === 1 && bits === 24) samples[i] = data.readIntLE(o, 3) / 8388608;
    else if (format === 3 && bits === 32) samples[i] = data.readFloatLE(o);
    else throw new Error(`${path}: unsupported WAV format ${format} / ${bits}-bit`);
  }
  return { sampleRate, samples };
}
