import { chromium, type Browser } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

/**
 * Fake microphone for Chromium: a generated WAV played through getUserMedia
 * (--use-file-for-fake-audio-capture). The file loops.
 */

export const SR = 48000;
export const TARGET_HZ = 220; // A3

/** 1 s silence, then a sung-like A3: 5 harmonics, ±30-cent 5.5 Hz vibrato. */
export function fakeVoice(seconds = 4): Int16Array {
  const n = SR * seconds;
  const out = new Int16Array(n);
  const amps = [0.5, 0.3, 0.2, 0.12, 0.08];
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if (t < 1) continue;
    const cents = 30 * Math.sin(2 * Math.PI * 5.5 * (t - 1));
    phase += (2 * Math.PI * TARGET_HZ * 2 ** (cents / 1200)) / SR;
    const fade = Math.min(1, (t - 1) / 0.05);
    let s = 0;
    for (let k = 0; k < amps.length; k++) s += amps[k] * Math.sin((k + 1) * phase);
    out[i] = Math.round(s * 0.45 * fade * 32767);
  }
  return out;
}

export function wavPcm16(samples: Int16Array, sampleRate: number): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  return buf;
}

export async function launchWithFakeMic(voicePath: string): Promise<Browser> {
  await writeFile(voicePath, wavPcm16(fakeVoice(), SR));
  return chromium.launch({
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${voicePath}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
}
