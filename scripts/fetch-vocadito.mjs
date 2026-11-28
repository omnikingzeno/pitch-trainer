#!/usr/bin/env node
/**
 * Fetch the Vocadito solo-singing dataset (CC BY 4.0) for the real-voice
 * regression suite (tests/realVoiceRegression.test.ts).
 *
 *   npm run fetch:vocadito                 # download from Zenodo (58.5 MB)
 *   npm run fetch:vocadito -- --zip <path> # use an already-downloaded vocadito.zip
 *
 * The zip is checked against Zenodo's published MD5, then only an allowlist of
 * paths (WAVs, F0 + note CSVs, README, metadata) is extracted into
 * tests/fixtures/vocadito/, which is git-ignored. Nothing is executed from the
 * archive and entry names are never used as paths unless they match the allowlist.
 *
 * Bittner, Pasalo, Bosch, Meseguer-Brocal & Rubinstein (2021), "vocadito: A
 * dataset of solo vocals with f0, note, and lyric annotations".
 * https://doi.org/10.5281/zenodo.5578807
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const ZIP_URL = 'https://zenodo.org/records/5578807/files/vocadito.zip?download=1';
const ZIP_MD5 = 'dea40fd18f14d899643c4ba221b33a46';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEST = join(ROOT, 'tests', 'fixtures', 'vocadito');
const MARKER = join(DEST, '.complete');
const EXPECTED_TRACKS = 40;

const ALLOW = [
  /^Audio\/vocadito_\d{1,2}\.wav$/,
  /^Annotations\/F0\/vocadito_\d{1,2}_f0\.csv$/,
  /^Annotations\/Notes\/vocadito_\d{1,2}_notesA[12]\.csv$/,
  /^Annotations\/README\.txt$/,
  /^vocadito_metadata\.csv$/,
];

function zipArg() {
  const i = process.argv.indexOf('--zip');
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function loadZip() {
  const local = zipArg();
  if (local) {
    console.log(`Using local zip: ${local}`);
    return readFile(local);
  }
  console.log(`Downloading ${ZIP_URL} …`);
  const res = await fetch(ZIP_URL, { headers: { 'User-Agent': 'pitch-trainer-fixture-fetch' } });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Minimal zip reader: stored + deflate entries, no zip64 (the archive is 58 MB). */
function* zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip file (no end-of-central-directory record)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (compSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new Error('zip64 not supported');
    yield {
      name,
      read() {
        if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Corrupt local header: ${name}`);
        const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
        const raw = buf.subarray(start, start + compSize);
        const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
        if (!data) throw new Error(`Unsupported compression method ${method}: ${name}`);
        if (data.length !== size) throw new Error(`Size mismatch: ${name}`);
        return data;
      },
    };
  }
}

async function main() {
  if (existsSync(MARKER) && (await readFile(MARKER, 'utf8')).trim() === ZIP_MD5) {
    console.log(`Vocadito already present in ${DEST}`);
    return;
  }
  const zip = await loadZip();
  const md5 = createHash('md5').update(zip).digest('hex');
  if (md5 !== ZIP_MD5) throw new Error(`MD5 mismatch: got ${md5}, expected ${ZIP_MD5}`);

  await rm(DEST, { recursive: true, force: true });
  let wavs = 0;
  let f0s = 0;
  let written = 0;
  for (const entry of zipEntries(zip)) {
    if (!ALLOW.some((re) => re.test(entry.name))) continue;
    const out = join(DEST, ...entry.name.split('/'));
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, entry.read());
    written++;
    if (entry.name.endsWith('.wav')) wavs++;
    if (entry.name.endsWith('_f0.csv')) f0s++;
  }
  if (wavs !== EXPECTED_TRACKS || f0s !== EXPECTED_TRACKS) {
    throw new Error(`Expected ${EXPECTED_TRACKS} WAV + F0 files, got ${wavs} WAV / ${f0s} F0`);
  }
  await writeFile(MARKER, `${ZIP_MD5}\n`);
  console.log(`Extracted ${written} files (${wavs} tracks) into ${DEST}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
