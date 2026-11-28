// Inspect / trim MPEG-1/2 Layer III files at frame boundaries, without re-encoding.
//
// Used to produce public/samples/piano/ from the Salamander Grand Piano MP3s
// (https://tonejs.github.io/audio/salamander/<note>.mp3):
//   node scripts/trim-mp3.mjs trim <downloadDir> public/samples/piano 2.5
// Drops the ID3 tag, keeps the Xing/LAME gapless header (updating its frame and
// byte counts, zeroing end padding and re-signing the LAME tag CRC).
//
// Usage: node scripts/trim-mp3.mjs inspect <dir>
//        node scripts/trim-mp3.mjs trim <inDir> <outDir> <seconds>
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function skipId3(buf) {
  if (buf.toString('latin1', 0, 3) !== 'ID3') return 0;
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  return 10 + size + (buf[5] & 0x10 ? 10 : 0);
}

function parseHeader(buf, o) {
  if (o + 4 > buf.length || buf[o] !== 0xff || (buf[o + 1] & 0xe0) !== 0xe0) return null;
  const verBits = (buf[o + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (buf[o + 1] >> 1) & 3; // 1 = Layer III
  if (verBits === 1 || layer !== 1) return null;
  const brIdx = buf[o + 2] >> 4;
  const srIdx = (buf[o + 2] >> 2) & 3;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const pad = (buf[o + 2] >> 1) & 1;
  const mpeg1 = verBits === 3;
  const bitrate = BITRATES[mpeg1 ? 1 : 2][brIdx] * 1000;
  const sampleRate = RATES[verBits][srIdx];
  const samples = mpeg1 ? 1152 : 576;
  const size = Math.floor(((samples / 8) * bitrate) / sampleRate) + pad;
  const mono = (buf[o + 3] >> 6) === 3;
  const sideInfo = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17;
  return { size, bitrate, sampleRate, samples, mono, xingOffset: o + 4 + sideInfo };
}

function frames(buf) {
  const out = [];
  let o = skipId3(buf);
  while (o < buf.length) {
    const h = parseHeader(buf, o);
    if (!h) {
      o++;
      continue;
    }
    out.push({ offset: o, ...h });
    o += h.size;
  }
  return out;
}

function xingInfo(buf, f) {
  const tag = buf.toString('latin1', f.xingOffset, f.xingOffset + 4);
  if (tag !== 'Xing' && tag !== 'Info') return null;
  const flags = buf.readUInt32BE(f.xingOffset + 4);
  let p = f.xingOffset + 8;
  const info = { tag, flags };
  if (flags & 1) {
    info.framesPos = p;
    info.frames = buf.readUInt32BE(p);
    p += 4;
  }
  if (flags & 2) {
    info.bytesPos = p;
    info.bytes = buf.readUInt32BE(p);
    p += 4;
  }
  if (flags & 4) p += 100;
  if (flags & 8) p += 4;
  info.lamePos = p;
  info.encoder = buf.toString('latin1', p, p + 9);
  if (/^(LAME|Lavc|Lavf)/.test(info.encoder)) {
    const d = p + 21;
    info.delayPadPos = d;
    info.delay = (buf[d] << 4) | (buf[d + 1] >> 4);
    info.padding = ((buf[d + 1] & 0x0f) << 8) | buf[d + 2];
  }
  return info;
}

// CRC-16/ARC (poly 0xA001 reflected), as used by the LAME tag.
function crc16(bytes) {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc & 0xffff;
}

const [cmd, inDir, outDir, secondsArg] = process.argv.slice(2);
const files = readdirSync(inDir).filter((f) => f.endsWith('.mp3')).sort();

for (const name of files) {
  const buf = readFileSync(join(inDir, name));
  const fr = frames(buf);
  const first = fr[0];
  const xing = xingInfo(buf, first);
  const audio = xing ? fr.slice(1) : fr;
  const dur = (audio.length * first.samples) / first.sampleRate;
  if (cmd === 'inspect') {
    console.log(
      `${name}: id3=${skipId3(buf)}B frames=${audio.length} ${first.sampleRate}Hz ${first.mono ? 'mono' : 'stereo'} ` +
        `${first.bitrate / 1000}kbps(first) dur=${dur.toFixed(2)}s xing=${xing ? `${xing.tag} frames=${xing.frames} enc=${JSON.stringify(xing.encoder)} delay=${xing.delay} pad=${xing.padding}` : 'none'}`,
    );
    continue;
  }
  if (cmd === 'trim') {
    const seconds = Number(secondsArg);
    const keep = Math.min(audio.length, Math.ceil((seconds * first.sampleRate) / first.samples));
    const kept = audio.slice(0, keep);
    const end = kept.at(-1).offset + kept.at(-1).size;
    const parts = [];
    if (xing) {
      const header = Buffer.from(buf.subarray(first.offset, first.offset + first.size));
      const rel = (pos) => pos - first.offset;
      const audioBytes = end - kept[0].offset;
      if (xing.framesPos) header.writeUInt32BE(keep, rel(xing.framesPos));
      if (xing.bytesPos) header.writeUInt32BE(first.size + audioBytes, rel(xing.bytesPos));
      if (xing.delayPadPos !== undefined) {
        // Cut mid-stream: no encoder end padding remains.
        const d = rel(xing.delayPadPos);
        header[d + 1] &= 0xf0;
        header[d + 2] = 0;
        // Re-sign the LAME tag (CRC over the first 190 bytes of the tag frame from frame start).
        const lameStart = rel(xing.lamePos);
        const crcPos = lameStart + 34;
        const crc = crc16(header.subarray(0, crcPos));
        header.writeUInt16BE(crc, crcPos);
      }
      parts.push(header);
    }
    parts.push(buf.subarray(kept[0].offset, end));
    mkdirSync(outDir, { recursive: true });
    const out = Buffer.concat(parts); // ID3 tag dropped
    writeFileSync(join(outDir, name), out);
    console.log(`${name}: ${buf.length} -> ${out.length} B, ${keep} frames = ${((keep * first.samples) / first.sampleRate).toFixed(2)} s`);
  }
}
