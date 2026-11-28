# Pitch Trainer

A **100% client-side, MIT-licensed, offline-capable** web app for training relative pitch and vocal intonation on
everyday phone and laptop microphones. All audio playback, DSP, and pitch estimation run in your browser. No
servers, no accounts, no uploads.

See [the architecture & development plan](open_source_pitch_trainer_development_plan_architecture_v6.md) for the full
design.

## Status: Phase 1a (core playable app)

**Ear Training** (`#/ear`): interval identification (m2–P8; ascending, descending, harmonic or mixed) on a
self-hosted Salamander grand piano, with per-interval accuracy for the session.

**Hold the Note** (`#/hold`): sing a target note (E1–C7) and hold it. The color-blind-accessible meter shows
needle position, ▲/●/▼ and a cent value. You also get Beginner/Standard/Pro tolerance, any-octave scoring, a piano
reference with a half-duplex mic lock, a headphone drone, and a strict instantaneous mode.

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
| rAF tuning meter (zero React renders per frame) | `src/components/PitchMeter.tsx` |
| Modes | `src/modes/EarQuiz.tsx`, `src/modes/PitchHold.tsx` |
| Debug Capture (Milestone 0) | `/debug/` |

**Tests:** about 120 Vitest tests (E1–C7 accuracy sweep; 5/6/7 Hz vibrato seeding across six phases; clicks, octave
bursts, grace dropouts, step lag, hop switching; hum and drone rejection; playback lock), plus Playwright: bundled
worklet smoke test, sample decoding, Ear Training round, and Hold the Note and Debug Capture with a fake microphone.

**Real-voice regression** (`tests/realVoiceRegression.test.ts`): the full pipeline runs on all 40
[Vocadito](https://doi.org/10.5281/zenodo.5578807) solo-singing clips (13.6 min, 7 languages, many recorded on phone and
laptop mics) and is scored frame by frame against the hand-corrected f0. Measured when it was added:

| Output | MACE | within ±10¢ | ±20¢ | ±50¢ | Octave errors | Voicing recall | False voicing |
| ------ | ---- | ----------- | ---- | ---- | ------------- | -------------- | ------------- |
| Detector (gated estimates) | 6.2¢ | 66.8% | 85.7% | 96.8% | 0.69% | 90.5% | 6.5% |
| Needle (smoothed display) | 6.8¢ | 62.9% | 81.7% | 93.1% | 0.49% | 97.7% | — |

The needle's false-voicing figure is not asserted: it bridges gaps under 200 ms on purpose. The annotations
themselves are expected to jitter by 3–5¢, so MACE near 6¢ is close to that floor.

**Phase 1b:** PWA/offline, saved progress, Note-in-Key and Chord Quality.

## Deviations from the v6 plan

| Plan | Now | Why |
| ---- | --- | --- |
| Voiced range 65–1500 Hz (C2–F♯6) | **40–2154 Hz (E1–C7, ±50¢)** | Real-device testing: deep basses and coloratura sopranos were cut off. The detector is accurate across this range (±2¢ sweep at 44.1/48 kHz). |
| HPF 35–40 Hz, LPF 2 kHz | HPF 35 Hz, LPF 3 kHz, MPM candidates limited to 30–2600 Hz | E1 keeps < 2 dB loss, C7 < 1 dB; with a 2 kHz cap, C7 and above read one octave low. |
| No lower lag limit in MPM | Lags beyond half the window ignored | A real laptop capture produced bogus 11–14 Hz readings from room noise. |
| pitchy `findPitch()` | pitchy `Autocorrelator` + in-house zero-allocation peak picking | `findPitch()` allocates on every call. |
| pitchy is 0BSD | pitchy 4.1.0 is MIT | Per its published `LICENSE`. |
| Noise floor = mean of the last 250 unvoiced frames | **25th percentile** of the same 250 frames | On real singing most low-clarity frames are consonants, breaths and note edges, often 20× louder than the room. The mean lifted the gate above the voice: Vocadito voicing recall was 77% overall and 12% on the worst clip; with the 25th percentile it is 90.5% and 73%, with pitch accuracy unchanged. |
| Piano samples 220–380 KB | Salamander samples trimmed to 2.5 s: 225 KB | Full-length files were 843 KB; intervals never need longer tails. |

## Getting started

Requires Node 22+.

```sh
npm install
npm run dev          # http://localhost:5173/  (Debug Capture at /debug/)
npm test             # Vitest: DSP accuracy, filters, math, capture format
npm run fetch:vocadito  # optional: 58.5 MB real-voice dataset for the regression suite (git-ignored)
npm run typecheck
npm run build        # static build in dist/, base path /pitch-trainer/
npx playwright install chromium webkit
npm run test:e2e     # real-browser worklet smoke test against vite build + preview
```

Set `BASE_PATH=/your-repo-name/` when building for a GitHub Pages repo with a different name. The deploy workflow
does this automatically.

> Microphone access requires a secure context: `localhost` or HTTPS. To test on a phone, use the deployed GitHub
> Pages URL (or an HTTPS tunnel to your dev server).

> Playwright's Windows WebKit build has no Web Audio, so the WebKit worklet test is skipped locally on Windows. It
> runs in CI on Linux.

## Contributing a Debug Capture

1. Open `/debug/` on the device you want to test (phone, laptop, with or without Bluetooth headphones).
2. Start the microphone and record a 5-second clip (1 s of silence, then a steady sung “ah”).
3. Optionally tick **Donate this clip as a CC0 test fixture** and/or untick device names.
4. Download the WAV + JSON and attach both to a GitHub issue describing your device and setup.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
