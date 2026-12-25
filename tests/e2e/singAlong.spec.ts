import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { fakeMelody, launchWithFakeMic, wavPcm16 } from './fakeMic';

const SR = 48000; // fakeMic's rate
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Frequency of a steady tone, from its zero crossings. */
function toneHz(samples: ArrayLike<number>, sampleRate: number): number {
  const ups: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) ups.push(i - samples[i] / (samples[i] - samples[i - 1]));
  }
  return ((ups.length - 1) * sampleRate) / (ups.at(-1)! - ups[0]);
}

/** What is stored for the only saved song. */
const savedSong = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ bytes: number; compressed?: boolean; codecs: (string | undefined)[] }>((resolve, reject) => {
        const request = indexedDB.open('pitch-trainer-songs');
        request.onsuccess = () => {
          const tx = request.result.transaction(['songs', 'tracks']);
          const songs = tx.objectStore('songs').getAll();
          const tracks = tx.objectStore('tracks').getAll();
          tx.oncomplete = () => {
            request.result.close();
            resolve({ bytes: songs.result[0].bytes, compressed: songs.result[0].compressed, codecs: tracks.result.map((t: { codec?: string }) => t.codec) });
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );

const canCompress = (page: Page) =>
  page.evaluate(async () => {
    if (typeof AudioEncoder === 'undefined') return false;
    return (await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })).supported;
  });

async function downloadWav(page: Page, button: string | RegExp) {
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: button, exact: true }).click();
  const download = await waiting;
  const file = await readFile((await download.path())!);
  const samples = new Int16Array(file.buffer.slice(file.byteOffset + 44, file.byteOffset + file.length));
  return {
    name: download.suggestedFilename().replaceAll('_', ' '), // WebKit on Linux writes spaces as underscores
    rate: file.readUInt32LE(24),
    left: samples.filter((_, i) => i % 2 === 0),
  };
}

test('Sing Along: compares a song with your range, changes key while playing, downloads and saves', async ({ page, browserName }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (!localStorage.getItem('pitch-trainer:progress')) {
      // A2–E4
      const vocalRanges = [{ at: '2026-12-20T10:00:00.000Z', low: 45, high: 64, breakMidi: null }];
      localStorage.setItem('pitch-trainer:progress', JSON.stringify({ version: 1, vocalRanges }));
    }
    if (typeof AudioContext !== 'function') return;
    // Listen to whatever reaches the speakers.
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode, ...rest: number[]) {
      if (to instanceof AudioDestinationNode && this.context instanceof AudioContext) {
        const tap = new AnalyserNode(this.context, { fftSize: 32768 });
        (window as unknown as { tap: AnalyserNode }).tap = tap;
        (connect as (...a: unknown[]) => AudioNode).call(this, tap);
      }
      return (connect as (...a: unknown[]) => AudioNode).call(this, to, ...rest);
    } as typeof connect;
  });
  await page.goto('./#/');
  await page.getByRole('link', { name: /Pick a song/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sing Along' })).toBeVisible();
  const hasWebAudio = await page.evaluate(() => typeof AudioContext === 'function' && typeof OfflineAudioContext === 'function');
  test.skip(!hasWebAudio && !process.env.CI, `${browserName} build has no Web Audio on this OS`);

  // Melody D3–A4 (19 semitones, as wide as the singer) over a steady A4 tone.
  const melody = fakeMelody([50, 55, 59, 62, 66, 69].map(hz), 0.9, 0.2);
  const tone = Int16Array.from(melody, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / SR)));
  const wav = (name: string, samples: Int16Array) => ({ name, mimeType: 'audio/wav', buffer: Buffer.from(wavPcm16(samples, SR)) });
  await page.getByText('Already have separate voice and music files?').click();
  await page.getByLabel('Vocals file').setInputFiles(wav('My Tune - vocals.wav', melody));
  await page.getByLabel('Music file').setInputFiles(wav('My Tune - music.wav', tone));
  await page.getByRole('button', { name: 'Open these files' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'My Tune' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('song-range')).toHaveText('D3 to A4');
  await expect(page.getByTestId('fit-original')).toContainText('In the original key, 2 notes are outside your range');
  await expect(page.getByTestId('fit-current')).toContainText('Too high: F♯4, A4');
  await expect(page.locator('.range-key.outside')).toHaveCount(2);
  await expect(page.getByTestId('fit-suggested')).toContainText('−5 semitones');

  // Play in the original key, then change key without stopping.
  const heardHz = () =>
    page.evaluate(() => {
      const { tap } = window as unknown as { tap: AnalyserNode };
      const spectrum = new Float32Array(tap.frequencyBinCount);
      tap.getFloatFrequencyData(spectrum);
      return (spectrum.indexOf(Math.max(...spectrum)) * tap.context.sampleRate) / tap.fftSize;
    });
  await page.getByLabel(/^Original singer/).fill('0');
  await page.getByRole('button', { name: '▶ Play' }).click();
  await expect(page.getByRole('button', { name: '⏸ Pause' })).toBeVisible();
  await expect.poll(async () => Math.abs((await heardHz()) - 440), { timeout: 5000 }).toBeLessThan(3);
  await page.getByRole('button', { name: 'Use my best key (−5)' }).click();
  await expect(page.getByTestId('song-key')).toHaveText('−5 semitones');
  await expect(page.getByTestId('fit-current')).toContainText('Every note is inside your range');
  await expect(page.locator('.range-key.outside')).toHaveCount(0);
  await expect.poll(async () => Math.abs((await heardHz()) - hz(64)), { timeout: 5000 }).toBeLessThan(3);
  await expect(page.getByTestId('song-time')).not.toContainText('0:00 /');
  await page.getByRole('button', { name: '⏸ Pause' }).click();

  // Files: same length, original and moved key.
  const original = await downloadWav(page, 'Music');
  expect(original.name).toBe('My Tune - music.wav');
  const moved = await downloadWav(page, /Music in your key/);
  expect(moved.name).toBe('My Tune - music (key -5).wav');
  expect(moved.left.length).toBe(original.left.length);
  expect(original.left.length / original.rate).toBeCloseTo(melody.length / SR, 2);
  const middle = (w: typeof moved) => w.left.subarray(w.rate, w.rate * 5);
  expect(toneHz(middle(original), original.rate)).toBeCloseTo(440, 0);
  expect(Math.abs(toneHz(middle(moved), moved.rate) - hz(64))).toBeLessThan(1);
  expect((await downloadWav(page, 'Vocals')).name).toBe('My Tune - vocals.wav');

  // Correcting the range changes the advice.
  await page.getByText('Song range looks wrong?').click();
  await page.getByLabel('Highest note').selectOption({ label: 'E4' });
  await expect(page.getByTestId('fit-original')).toContainText('Yes');
  await page.getByRole('button', { name: 'Use what the app heard' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('D3 to A4');
  await page.getByRole('button', { name: 'A4 is not the singer' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('D3 to F♯4');
  await page.getByRole('button', { name: 'Use what the app heard' }).click();

  // Listening to a note plays it with the singer turned up.
  await page.getByRole('button', { name: /^Listen to A4 at/ }).click();
  await expect(page.getByRole('button', { name: '⏸ Pause' })).toBeVisible();
  await expect(page.getByLabel(/^Original singer/)).toHaveValue('100');
  await expect(page.getByTestId('song-time')).toContainText(/0:0[4-7] \//);
  await page.getByRole('button', { name: '⏸ Pause' }).click();

  // Saved with its key, and gone when deleted.
  await page.reload();
  await page.getByRole('button', { name: 'Open My Tune' }).click();
  await expect(page.getByTestId('song-key')).toHaveText('−5 semitones');
  await page.getByRole('button', { name: '← All songs' }).click();
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Delete My Tune' }).click();
  await expect(page.getByTestId('song-list')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Sing Along: leaves out a quiet flute, also in songs saved by an older version', async ({ page, browserName }) => {
  await page.goto('./#/sing');
  const hasWebAudio = await page.evaluate(() => typeof OfflineAudioContext === 'function');
  test.skip(!hasWebAudio && !process.env.CI, `${browserName} build has no Web Audio on this OS`);

  const lead = fakeMelody([57, 60, 64, 60, 57].map(hz), 0.9, 0.2);
  const flute = fakeMelody([69, 72].map(hz), 0.9, 0.2).map((x) => Math.round(x * 0.25));
  const voice = new Int16Array(lead.length + flute.length);
  voice.set(lead);
  voice.set(flute, lead.length);
  const file = (name: string) => ({ name, mimeType: 'audio/wav', buffer: Buffer.from(wavPcm16(voice, SR)) });
  await page.getByText('Already have separate voice and music files?').click();
  await page.getByLabel('Vocals file').setInputFiles(file('Flute - vocals.wav'));
  await page.getByLabel('Music file').setInputFiles(file('Flute - music.wav'));
  await page.getByRole('button', { name: 'Open these files' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('A3 to E4', { timeout: 20_000 });
  await page.getByText('Song range looks wrong?').click();
  await expect(page.getByTestId('left-out')).toContainText(/A4 0:0\d, C5 0:0\d/);

  // Make it look like a song saved before the app could tell them apart.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('pitch-trainer-songs');
        request.onsuccess = () => {
          const tx = request.result.transaction('songs', 'readwrite');
          tx.onabort = () => reject(tx.error ?? new Error('No saved song to change.'));
          const songs = tx.objectStore('songs');
          const all = songs.getAll();
          all.onsuccess = () => {
            const { notesVersion: _, ...old } = all.result[0];
            const notes = old.notes.map(({ other: _o, ...n }: { other?: boolean }) => n);
            songs.put({ ...old, notes, range: { low: 57, high: 72 } });
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await page.getByRole('button', { name: 'Open Flute' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('A3 to E4', { timeout: 20_000 });
  await page.reload();
  await page.getByRole('button', { name: 'Open Flute' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('A3 to E4', { timeout: 500 });
});

test('Sing Along: saves songs compressed where that works, and plays and downloads them again', async ({ page, browserName }) => {
  let reason = '';
  page.on('console', (m) => {
    if (m.text().startsWith('Keeping the tracks uncompressed')) reason = m.text();
  });
  await page.goto('./#/sing');
  test.skip(!(await canCompress(page)), `${browserName} build cannot compress audio on this OS`);
  const voice = fakeMelody([57, 60, 64, 60].map(hz), 0.9, 0.2);
  // An A for four seconds, then an E, so that a shift in time shows.
  const change = Math.round(voice.length / 2);
  const music = Int16Array.from(voice, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * (i < change ? 440 : 660) * i) / SR)));
  const file = (name: string, samples: Int16Array) => ({ name, mimeType: 'audio/wav', buffer: Buffer.from(wavPcm16(samples, SR)) });
  await page.getByText('Already have separate voice and music files?').click();
  await page.getByLabel('Vocals file').setInputFiles(file('Small - vocals.wav', voice));
  await page.getByLabel('Music file').setInputFiles(file('Small - music.wav', music));
  await page.getByRole('button', { name: 'Open these files' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('A3 to E4', { timeout: 20_000 });
  const saved = await savedSong(page);
  if (browserName !== 'chromium' && !saved.compressed) {
    // The app checks its own result, and keeps the original if a browser's encoder falls short.
    console.log(`[${browserName}] ${reason}`);
    expect(reason).not.toBe('');
    expect(saved.codecs).toEqual([undefined, undefined]);
  } else {
    expect(saved).toMatchObject({ compressed: true, codecs: ['opus', 'opus'] });
    expect(saved.bytes).toBeLessThan((2 * 2 * 2 * voice.length) / 5);
  }

  await page.reload();
  await page.getByRole('button', { name: 'Open Small' }).click();
  const got = await downloadWav(page, 'Music');
  expect(got.left.length / got.rate).toBeCloseTo(music.length / SR, 2);
  const at = Math.round((change / SR) * got.rate);
  const part = (from: number, to: number) => got.left.subarray(at + from * got.rate, at + to * got.rate);
  expect(toneHz(part(-1, -0.02), got.rate)).toBeCloseTo(440, 0);
  expect(toneHz(part(0.02, 1), got.rate)).toBeCloseTo(660, 0);
  expect((await downloadWav(page, 'Vocals')).left.length).toBe(got.left.length);
  await page.getByRole('button', { name: '▶ Play' }).click();
  await expect(page.getByTestId('song-time')).toContainText('0:01 /');
  await page.getByRole('button', { name: 'Lower the key' }).click();
  await expect(page.getByTestId('song-time')).toContainText('0:03 /');
});

test('Sing Along: downloads only the chosen splitter, and remembers the choice', async ({ page, browserName }) => {
  const asked: string[] = [];
  await page.route('https://huggingface.co/**', (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto('./#/sing');
  const [quick, best] = [page.getByRole('radio', { name: 'Quick' }), page.getByRole('radio', { name: 'Best quality' })];
  await expect(best).toBeChecked(); // suggested on a computer
  await quick.check();
  await page.reload();
  await expect(quick).toBeChecked();
  const hasWebAudio = await page.evaluate(() => typeof OfflineAudioContext === 'function');
  test.skip(!hasWebAudio && !process.env.CI, `${browserName} build has no Web Audio on this OS`);

  const song = { name: 'Song.wav', mimeType: 'audio/wav', buffer: Buffer.from(wavPcm16(fakeMelody([57, 60].map(hz), 0.9, 0.2), SR)) };
  for (const [choice, files] of [[quick, /spleeter/], [best, /htdemucs/]] as const) {
    asked.length = 0;
    await choice.check();
    await page.getByLabel('Choose a song').setInputFiles(song);
    const failed = page.locator('.banner');
    const opened = page.getByTestId('song-range');
    await expect(failed.or(opened), await page.getByTestId('split-status').textContent({ timeout: 1000 }).catch(() => '') ?? '').toBeVisible({ timeout: 45_000 });
    if (browserName === 'webkit' && asked.length === 0) {
      // On some systems WebKit's workers get past the stand-in and download the real model.
      console.log(`[webkit] not intercepted; ${(await opened.count()) ? `split with the real model, range ${await opened.innerText()}` : await failed.innerText()}`);
      return;
    }
    await expect(failed).toContainText('Download failed (503)');
    expect(asked.length).toBeGreaterThan(0);
    for (const url of asked) expect(url).toMatch(files);
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true });
  test('Sing Along: suggests the quick splitter and fits the screen', async ({ page, browserName }) => {
    await page.addInitScript(() => {
      const { matchMedia } = window;
      window.matchMedia = (q) => (q === '(pointer: coarse)' ? ({ matches: true } as MediaQueryList) : matchMedia.call(window, q));
    });
    await page.goto('./#/sing');
    await expect(page.getByRole('radio', { name: 'Quick' })).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), browserName).toBeLessThanOrEqual(0);
  });
});

/** Open a song made of these notes (MIDI), each held for this long. */
async function openMelody(page: Page, midis: number[], noteSec: number) {
  const melody = fakeMelody(midis.map(hz), noteSec, 0.2);
  const file = (name: string) => ({ name, mimeType: 'audio/wav', buffer: Buffer.from(wavPcm16(melody, SR)) });
  await page.getByText('Already have separate voice and music files?').click();
  await page.getByLabel('Vocals file').setInputFiles(file('Tune - vocals.wav'));
  await page.getByLabel('Music file').setInputFiles(file('Tune - music.wav'));
  await page.getByRole('button', { name: 'Open these files' }).click();
  await expect(page.getByTestId('melody-graph')).toBeVisible({ timeout: 20_000 });
}

test('Sing Along: shows the song’s note and the singer’s, in any key and octave', async ({ browserName, baseURL }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Fake audio capture is a Chromium feature');
  const browser = await launchWithFakeMic(testInfo.outputPath('fake-voice.wav')); // keeps singing A3
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(new URL('#/sing', baseURL).href);
    await openMelody(page, [69], 20); // A4, an octave above the singer
    const [song, you, hint] = ['song', 'you', 'hint'].map((id) => page.getByTestId(`melody-${id}`));

    // Stored with the song: there before anything plays.
    await page.getByLabel('Position').fill('5');
    await expect(song).toHaveText('A4');
    await expect(you).toHaveCount(0);

    await page.getByRole('button', { name: '▶ Play' }).click();
    await page.getByRole('button', { name: '🎤 Show my voice' }).click();
    await expect(you).toHaveText('A3', { timeout: 10_000 });
    await expect(hint).toHaveText('in tune, an octave lower');
    // In a key two semitones up, the same singing is too low.
    await page.getByRole('button', { name: 'Raise the key' }).click();
    await page.getByRole('button', { name: 'Raise the key' }).click();
    await expect(song).toHaveText('B4');
    await expect(hint).toHaveText('too low, an octave lower', { timeout: 10_000 });
    await expect(you).toHaveText('A3');

    await page.getByRole('button', { name: 'Stop microphone' }).click();
    await expect(you).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Sing Along: explains a file it cannot read, and asks for a range when there is none', async ({ page, browserName }) => {
  await page.goto('./#/sing');
  const hasWebAudio = await page.evaluate(() => typeof OfflineAudioContext === 'function');
  test.skip(!hasWebAudio && !process.env.CI, `${browserName} build has no Web Audio on this OS`);
  await page.getByLabel('Choose a song').setInputFiles({ name: 'notes.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not audio') });
  await expect(page.getByText('“notes.mp3” could not be read')).toBeVisible();

  const melody = fakeMelody([57, 60].map(hz), 0.9, 0.2);
  const file = (name: string) => ({ name, mimeType: 'audio/wav', buffer: Buffer.from(wavPcm16(melody, SR)) });
  await page.getByText('Already have separate voice and music files?').click();
  await page.getByLabel('Vocals file').setInputFiles(file('a.wav'));
  await page.getByLabel('Music file').setInputFiles(file('b.wav'));
  await page.getByRole('button', { name: 'Open these files' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('A3 to C4', { timeout: 20_000 });
  await expect(page.getByRole('link', { name: 'Find your vocal range' })).toBeVisible();
});

test('Sing Along: opens a song saved as Blobs by an older version', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only browsers that could store Blobs have such songs');
  await page.goto('./#/sing');
  await expect(page.getByRole('heading', { level: 1, name: 'Sing Along' })).toBeVisible();
  // As the app stores them: stereo at 44.1 kHz.
  const mono = fakeMelody([57, 60].map((m) => (hz(m) * SR) / 44100), 0.9, 0.2);
  const bytes = [...wavPcm16(Int16Array.from({ length: mono.length * 2 }, (_, i) => mono[i >> 1]), 44100)];
  await page.evaluate(
    (wav) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('pitch-trainer-songs');
        request.onsuccess = () => {
          const tx = request.result.transaction(['songs', 'tracks'], 'readwrite');
          const blob = new Blob([new Uint8Array(wav)], { type: 'audio/wav' });
          tx.objectStore('tracks').put({ voice: blob, drums: null, band: blob }, 'old');
          tx.objectStore('songs').put({ id: 'old', title: 'Old Song', addedAt: '2026-12-01T00:00:00.000Z', seconds: 2, notes: [], range: null, rangeCorrected: false, key: 0, bytes: 1 });
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        };
      }),
    bytes,
  );
  await page.reload();
  await page.getByRole('button', { name: 'Open Old Song' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('A3 to C4', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: '▶ Play' })).toBeEnabled();

  // Back in the list, it is made smaller; the notes and everything else stay.
  await page.getByRole('button', { name: '← All songs' }).click();
  await expect.poll(async () => (await savedSong(page)).compressed, { timeout: 20_000 }).toBe(true);
  expect((await savedSong(page)).codecs).toEqual(['opus', 'opus']);
  await page.reload();
  await page.getByRole('button', { name: 'Open Old Song' }).click();
  await expect(page.getByTestId('song-range')).toHaveText('A3 to C4');
  await page.getByRole('button', { name: '▶ Play' }).click();
  await expect(page.getByTestId('song-time')).toContainText('0:01 /');
});
