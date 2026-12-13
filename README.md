# Pitch Trainer

A **100% client-side, MIT-licensed, offline-capable** web app for training relative pitch and vocal intonation on
everyday phone and laptop microphones. All audio playback, DSP, and pitch estimation run in your browser. No
servers, no accounts, no uploads.

See [the architecture & development plan](open_source_pitch_trainer_development_plan_architecture_v6.md) for the full
design.

## Status: Phase 3 (contributor features); Phase 2 waits on real-device captures

**Ear Training**, all on a self-hosted Salamander grand piano:

- **Intervals** (`#/ear`): m2–P8; ascending, descending, harmonic or mixed.
- **Note in Key** (`#/ear/key`): the key is set by an I–IV–V–I cadence (i–iv–V–i in minor) or its tonic chord before
  each note, never a fixed C4. Any of the 12 major or natural-minor keys, or a new key every question; the anchor can
  be turned off. Answers are scale degrees with movable-do solfège.
- **Chords** (`#/ear/chords`): major, minor, diminished, augmented and the five common sevenths, as block chords or
  arpeggios, optionally inverted.

**Saved progress:** per-interval, per-scale-degree and per-chord accuracy, personal-best holds (per tolerance tier
and strict mode) and every mode's settings are kept in `localStorage` (`src/state/progressStore.ts`). The home page
shows a summary and can reset it. Nothing leaves the device.

**Offline:** installable PWA. Workbox precaches the app, the bundled worklet, both pages and the 13 piano samples
(27 files, 621 KB). Updates wait for the user to tap **Reload**, then every tab switches at once, so an old worklet
never runs with a new bundle.

**Settings** (`#/settings`, ⚙ in the nav): note names in Western (C D E), fixed-do solfège (Do Re Mi) or Indian sargam
(Sa Re Ga, with a chosen Sa, komal/tivra marks and dots for the lower and upper octaves), and concert pitch from
A4 = 430 to 450 Hz. Concert pitch retunes the piano, Hold the Note targets, the meter and the tuner. In Note in Key, sargam puts
Sa on the key's tonic and names the key by its thaat (Bilawal for major, Asavari for minor).

**Keyboard and MIDI:** in every Ear Training track, <kbd>1</kbd>–<kbd>9</kbd>, <kbd>0</kbd>, <kbd>-</kbd>,
<kbd>=</kbd> answer (or replay a choice after answering), <kbd>Space</kbd> starts or replays and <kbd>Enter</kbd>
goes next. With a MIDI keyboard (Web MIDI: Chrome, Edge, Firefox), play the answer instead: the two notes of an
interval, the note in the key (any octave), or the chord in any voicing.

**Pitch history:** Hold the Note and the tuner show the last 5 seconds as a scrolling trace under the meter: the instant pitch
(vibrato visible) and the steadied pitch that is scored, over the tolerance band.

**Mic check** (`#/check`): an optional 10-second diagnostic, never required to sing. Stay quiet, say “test, test,
test”, then sing and stop. It reports background noise, whether the mic is band-limited (a Bluetooth headset in call
mode), voice-to-noise ratio, clipping headroom and the room's echo, with plain advice for each. The measured echo
lengthens Hold the Note's quiet period after a reference note (50–500 ms). Analysis runs in the browser on audio
that is then discarded.

**Hold the Note** (`#/hold`): sing a target note (E1–C7) and hold it. The color-blind-accessible meter shows
needle position, ▲/●/▼ and a cent value. You also get Beginner/Standard/Pro tolerance, any-octave scoring, a piano
reference with a half-duplex mic lock, a headphone drone, and a strict instantaneous mode.

**Tuner** (`#/tuner`): tune an instrument from its sound. Chromatic (nearest note) or a preset for guitar, bass
guitar, ukulele, violin, viola or cello, which tunes to the nearest open string, however far off, or to one string you
pick. ±5¢ counts as in tune; the note only changes when another is clearly closer, so it does not flicker at the
boundary, and the last note stays on screen as a plucked string fades. Follows the concert pitch and notation settings.

| Piece | File |
| ----- | ---- |
| DSP core (clip/flat-top detector, 35 Hz HPF, 3 kHz LPF, zero-allocation MPM) shared by worklet & tests | `src/audio/dspCore.ts`, `mpm.ts`, `biquad.ts` |
| Vite-bundled AudioWorklet with audio-clock timestamps | `src/audio/pitchWorklet.ts` |
| Mic lifecycle, settings inspection, iOS `audioSession`, frame-start playback lock | `src/audio/micSession.ts` |
| Noise floor, hysteresis gate, mains-hum & octave-folded drone-bleed guards | `src/audio/noiseTracker.ts` |
| Octave-jump guard, grace period, 400 ms settle + 170 ms seed, 1.5 Hz vibrato filter | `src/audio/pitchTracker.ts` |
| Tolerance tiers, octave folding, hold timer with retroactive credit | `src/audio/scoringEngine.ts` |
| Per-frame pipeline (lock → noise → gate → guards → tracker) | `src/audio/pitchPipeline.ts` |
| Piano (smplr, local samples) + additive drone | `src/audio/audioPlayer.ts` |
| rAF tuning meters (zero React renders per frame) | `src/components/PitchMeter.tsx`, `TunerMeter.tsx` |
| Tuner note and string choice | `src/audio/tuner.ts` |
| Modes | `src/modes/EarQuiz.tsx`, `NoteInKeyQuiz.tsx`, `ChordQuiz.tsx`, `PitchHold.tsx`, `TunerMode.tsx` (shared round logic in `useQuiz.ts`) |
| Note-in-Key cadences and voice leading, chord voicings | `src/audio/noteInKey.ts`, `src/audio/chords.ts` |
| Saved progress and settings | `src/state/progressStore.ts` |
| Service-worker update prompt | `src/components/UpdatePrompt.tsx` |
| Debug Capture (Milestone 0) | `/debug/` |

**Tests:** about 200 Vitest tests (E1–C7 accuracy sweep; 5/6/7 Hz vibrato seeding across six phases; clicks, octave
bursts, grace dropouts, step lag, hop switching; hum and drone rejection; playback lock; cadence voice leading and
chord voicings in every key; progress-document validation), plus Playwright: bundled worklet smoke test, sample
decoding, a round of each Ear Training track with saved settings and accuracy, Hold the Note (including a saved
personal best), the tuner and Debug Capture with a fake microphone, and the service worker's scope, precache and a full offline
reload.

**Real-voice regression** (`tests/realVoiceRegression.test.ts`): the full pipeline runs on all 40
[Vocadito](https://doi.org/10.5281/zenodo.5578807) solo-singing clips (13.6 min, 7 languages, many recorded on phone and
laptop mics) and is scored frame by frame against the hand-corrected f0. Measured when it was added:

| Output | MACE | within ±10¢ | ±20¢ | ±50¢ | Octave errors | Voicing recall | False voicing |
| ------ | ---- | ----------- | ---- | ---- | ------------- | -------------- | ------------- |
| Detector (gated estimates) | 6.2¢ | 66.8% | 85.7% | 96.8% | 0.69% | 90.5% | 6.5% |
| Needle (smoothed display) | 6.8¢ | 62.9% | 81.7% | 93.1% | 0.49% | 97.7% | — |

The needle's false-voicing figure is not asserted: it bridges gaps under 200 ms on purpose. The annotations
themselves are expected to jitter by 3–5¢, so MACE near 6¢ is close to that floor.

**Calibrated so far (Phase 2):**

- **Gate minimum floor** (`DEFAULT_MIN_FLOOR`): lowered from −60 to −80 dBFS after replaying Vocadito 24 and 36 dB
  quieter over converter noise, to simulate low-gain laptop mics with AGC off. A −36 dB regression test now guards it
  (90.0% recall, 5.1% false voicing).
- **Bluetooth call-mode check:** 22 of the 40 Vocadito clips turned out to be recorded through a 16 kHz path (a
  cliff of more than 30 dB between 8 and 10 kHz), the same band limit as a headset in call mode. The check flags all 22
  and none of the 18 full-range clips, each at least 8 dB from its threshold, and a regression test keeps it that way.

**Still needs real devices:** iPhone/Android Debug Capture clips to check the floor on phones, AirPods mic routing
on a physical iPhone, and the OS-suppression hypothesis (whether iOS Voice Isolation or Android OEM processing clamps
sustained vowels). No OS-suppression warning ships until captures confirm it.

## Deviations from the v6 plan

| Plan | Now | Why |
| ---- | --- | --- |
| Voiced range 65–1500 Hz (C2–F♯6) | **40–2154 Hz (E1–C7, ±50¢)** | Real-device testing: deep basses and coloratura sopranos were cut off. The detector is accurate across this range (±2¢ sweep at 44.1/48 kHz). |
| HPF 35–40 Hz, LPF 2 kHz | HPF 35 Hz, LPF 3 kHz, MPM candidates limited to 30–2600 Hz | E1 keeps < 2 dB loss, C7 < 1 dB; with a 2 kHz cap, C7 and above read one octave low. |
| No lower lag limit in MPM | Lags beyond half the window ignored | A real laptop capture produced bogus 11–14 Hz readings from room noise. |
| pitchy `findPitch()` | pitchy `Autocorrelator` + in-house zero-allocation peak picking | `findPitch()` allocates on every call. |
| pitchy is 0BSD | pitchy 4.1.0 is MIT | Per its published `LICENSE`. |
| Noise floor = mean of the last 250 unvoiced frames | **25th percentile** of the same 250 frames | On real singing most low-clarity frames are consonants, breaths and note edges, often 20× louder than the room. The mean lifted the gate above the voice: Vocadito voicing recall was 77% overall and 12% on the worst clip; with the 25th percentile it is 90.5% and 73%, with pitch accuracy unchanged. |
| Gate `minFloor` 0.001 (−60 dBFS) | **1e-4 (−80 dBFS)** | Vocadito 36 dB quieter: 0.001 cut voicing recall to 53% (worst clip 0%); 1e-4 keeps 90% with no extra false voicing. The measured room floor sets the gate almost everywhere. |
| Call-mode check: 4th-order 9 kHz HPF energy | **Pooled FFT energy 9–16 kHz vs 0.3–4 kHz, threshold −52 dB** | The HPF is only ~6 dB down at 7.8 kHz, so energy just under an 8 kHz cutoff leaked through. The FFT ratio separates Vocadito's 16 kHz-path clips (≤ −63 dB) from full-range ones (≥ −42 dB). |
| Keyboard: `1–9` / `A–G` to answer | `1–9`, `0`, `-`, `=` for answers 1–12 | No track answers with absolute note letters (they are intervals, scale degrees and chord qualities), and 12 intervals need more than nine keys. A MIDI keyboard covers "play the note". |
| Piano samples 220–380 KB | Salamander samples trimmed to 2.5 s: 225 KB | Full-length files were 843 KB; intervals never need longer tails. |

## Getting started

Requires Node 22+.

```sh
npm install
npm run dev          # http://localhost:5173/  (Debug Capture at /debug/)
npm test             # Vitest: DSP accuracy, filters, math, capture format
npm run fetch:vocadito  # optional: 58.5 MB real-voice dataset for the regression suite (git-ignored)
npm run typecheck
npm run build        # static build + service worker in dist/, base path /pitch-trainer/
npx playwright install chromium webkit
npm run test:e2e     # real-browser worklet smoke test against vite build + preview
```

Set `BASE_PATH=/your-repo-name/` when building for a GitHub Pages repo with a different name. The deploy workflow
does this automatically. It runs only when started by hand (Actions → Deploy to GitHub Pages → Run workflow), because
Pages on a private repository needs a paid GitHub plan; CI runs on every push and pull request.

> Microphone access requires a secure context: `localhost` or HTTPS. To test on a phone on the same Wi-Fi, run
> `npm run phone`: it builds the app and serves it over HTTPS with a self-signed certificate at the "Network" address
> it prints (e.g. `https://192.168.0.10:4173/pitch-trainer/`). Accept the certificate warning once on the phone. The
> service worker does not register on a self-signed certificate, so offline mode is not available that way.

> Playwright's Windows WebKit build has no Web Audio, so the WebKit worklet test is skipped locally on Windows. It
> runs in CI on Linux.

> The service worker only runs in production builds (`npm run build && npm run preview`), not in `npm run dev`.
> Icons are generated by `node scripts/make-icons.mjs`.

## Contributing a Debug Capture

1. Open `/debug/` on the device you want to test (phone, laptop, with or without Bluetooth headphones).
2. Start the microphone and record a 5-second clip (1 s of silence, then a steady sung “ah”).
3. Optionally tick **Donate this clip as a CC0 test fixture** and/or untick device names.
4. Download the WAV + JSON and attach both to a GitHub issue describing your device and setup.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
