import { expect, test, type Page } from '@playwright/test';

async function needsWebAudio(page: Page, browserName: string) {
  const ok = await page.evaluate(() => typeof AudioContext === 'function');
  test.skip(!ok && !process.env.CI, `${browserName} build has no Web Audio on this OS`);
}

test('keyboard: Space starts and replays, number keys answer, Enter goes next', async ({ page, browserName }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/ear');
  await needsWebAudio(page, browserName);
  await expect(page.getByText(/Keyboard:/)).toBeVisible();

  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: '↻ Replay' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.answer-key').first()).toHaveText('1');
  await page.keyboard.press('2');
  await expect(page.getByRole('status').filter({ hasText: /Correct|Not quite/ })).toBeVisible();
  await expect(page.getByTestId('quiz-score')).toHaveText(/^[01] \/ 1 correct$/);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: /Correct|Not quite/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('settings: sargam and concert pitch reach Hold the Note and the piano', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/');
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

  await page.getByLabel(/Indian sargam/).check();
  await expect(page.getByTestId('notation-preview')).toContainText('Sa Re Ga Ma Pa Dha Ni Ṡa');
  await page.getByLabel('Sa is').selectOption({ label: 'D' });
  await page.getByLabel(/A4 = 440 Hz/).fill('442');
  await expect(page.getByText('A4 = 442 Hz')).toBeVisible();

  // A3 with Sa = D: A3 is mandra Pa; 442 Hz concert pitch → 221.0 Hz.
  await page.goto('./#/hold');
  await expect(page.getByTestId('target-note')).toHaveText('P̣a');
  await expect(page.getByTestId('target-note')).toHaveAttribute('aria-label', 'mandra Pa');
  await expect(page.locator('.target-hz')).toHaveText('221.0 Hz · A4 = 442');

  // Saved across reloads; Western again restores letter names.
  await page.reload();
  await expect(page.getByTestId('target-note')).toHaveText('P̣a');
  await page.goto('./#/settings');
  await page.getByLabel(/Western/).check();
  await page.getByRole('button', { name: 'Reset to 440 Hz' }).click();
  await page.goto('./#/hold');
  await expect(page.getByTestId('target-note')).toHaveText('A3');
  await expect(page.locator('.target-hz')).toHaveText('220.0 Hz');
  expect(errors).toEqual([]);
});

/** Fake Web MIDI: one keyboard whose note-ons the test can send. */
async function installFakeMidi(page: Page) {
  await page.addInitScript(() => {
    const input = { name: 'Test Keys', state: 'connected', onmidimessage: null as null | ((e: unknown) => void) };
    const access = { inputs: new Map([['in-1', input]]), outputs: new Map(), onstatechange: null };
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: () => Promise.resolve(access), configurable: true });
    (window as unknown as { __midiNotes: (notes: number[]) => void }).__midiNotes = (notes) => {
      for (const n of notes) input.onmidimessage?.({ data: new Uint8Array([0x90, n, 100]), timeStamp: performance.now() });
    };
  });
}

const sendNotes = (page: Page, notes: number[]) => page.evaluate((n) => (window as unknown as { __midiNotes: (x: number[]) => void }).__midiNotes(n), notes);

test('Web MIDI: play the answer on a keyboard in all three tracks', async ({ page, browserName }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await installFakeMidi(page);

  // Chords: C–E–G in first inversion is "Major".
  await page.goto('./#/ear/chords');
  await needsWebAudio(page, browserName);
  await page.getByRole('button', { name: /Answer with a MIDI keyboard/ }).click();
  await expect(page.getByTestId('midi-panel')).toContainText('Test Keys: play the chord (any voicing) to answer.');
  await page.getByRole('button', { name: '▶ Start' }).click();
  await expect(page.getByRole('button', { name: '↻ Replay' })).toBeVisible({ timeout: 15_000 });
  await sendNotes(page, [64, 67, 72]);
  await expect(page.locator('.answer[data-state]').first()).toBeVisible();
  await expect(page.getByTestId('quiz-score')).toHaveText(/^[01] \/ 1 correct$/);
  const majorButton = page.getByRole('group', { name: 'Your answer' }).getByRole('button', { name: /Major/ });
  await expect(majorButton).toHaveAttribute('data-state', /correct|wrong/);

  // A note outside every answer is rejected with a hint, not scored.
  await page.getByRole('button', { name: 'Next →' }).click();
  await sendNotes(page, [60, 61]);
  await page.waitForTimeout(400);
  await expect(page.getByTestId('midi-panel')).toContainText('doesn’t match any of the answers');
  await expect(page.getByTestId('quiz-score')).toHaveText(/\/ 1 correct$/);

  // Connection survives switching tracks. Note in Key (C major): middle C is degree 1.
  await page.getByRole('link', { name: 'Note in Key' }).click();
  await expect(page.getByTestId('midi-panel')).toContainText('play the note (any octave)');
  await page.getByRole('button', { name: '▶ Start' }).click();
  await expect(page.getByRole('button', { name: '↻ Replay' })).toBeVisible({ timeout: 15_000 });
  await sendNotes(page, [72]);
  await expect(page.getByRole('group', { name: 'Your answer' }).getByRole('button', { name: /Do/ })).toHaveAttribute('data-state', /correct|wrong/);

  // Intervals: G then C above = Perfect 4th.
  await page.getByRole('link', { name: 'Intervals' }).click();
  await page.getByRole('button', { name: '▶ Start' }).click();
  await expect(page.getByRole('button', { name: '↻ Replay' })).toBeVisible({ timeout: 15_000 });
  await sendNotes(page, [55, 60]);
  await expect(page.getByRole('group', { name: 'Your answer' }).getByRole('button', { name: /Perfect 4th/ })).toHaveAttribute(
    'data-state',
    /correct|wrong/,
  );
  expect(errors).toEqual([]);
});
