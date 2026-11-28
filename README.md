# Pitch Trainer

A **100% client-side, MIT-licensed, offline-capable** web app for training relative pitch and vocal intonation on
everyday phone and laptop microphones. All audio playback, DSP, and pitch estimation run in your browser. No
servers, no accounts, no uploads.

See [the architecture & development plan](open_source_pitch_trainer_development_plan_architecture_v6.md) for the full
design.

## Status: Milestone 0 (Debug Capture & bundled worklet)

| Piece | File | State |
| ----- | ---- | ----- |
| DF2T Butterworth biquads (2nd & cascaded 4th order) | `src/audio/biquad.ts` | ✅ |
| Zero-allocation McLeod Pitch Method (pitchy `Autocorrelator`) | `src/audio/mpm.ts` | ✅ |
| `DspCore`: pre-filter clip/flat-top, 35 Hz HPF, 3 kHz LPF, ring buffer, RMS, MPM, HFP diagnostic tap | `src/audio/dspCore.ts` | ✅ |
| Vite-bundled `AudioWorkletProcessor` (`?worker&url`, audio-clock timestamps) | `src/audio/pitchWorklet.ts` | ✅ |
| Mic lifecycle, honest settings inspection, iOS `audioSession`, frame-start lock math | `src/audio/micSession.ts` | ✅ |
| Count-based noise floor + range-checked hysteresis gate | `src/audio/noiseTracker.ts` | ✅ (hum & drone guards: next) |
| Debug Capture: 5 s float32 WAV + JSON telemetry, opt-in CC0 donation | `src/audio/debugCapture.ts`, `/debug/` | ✅ |
| Vitest synthetic suite, Playwright worklet smoke test, CI & Pages deploy | `tests/`, `.github/workflows/` | ✅ |

Next up (Phase 1a core): piano samples + `audioPlayer.ts`, hum/drone stationarity guards, `pitchTracker.ts`
(octave guard, 1.5 Hz vibrato filter with 400 ms settle), `PitchMeter`, Mode 2, and Mode 1 intervals.

## Deviations from the v6 plan

| Plan | Now | Why |
| ---- | --- | --- |
| Voiced range 65–1500 Hz (C2–F♯6) | **40–2154 Hz (E1–C7, ±50¢)** | Real-device testing: deep basses and coloratura sopranos were cut off. The detector is accurate across this range (±2¢ sweep at 44.1/48 kHz). |
| HPF 35–40 Hz, LPF 2 kHz | HPF 35 Hz, LPF 3 kHz, MPM candidates limited to 30–2600 Hz | E1 keeps < 2 dB loss, C7 < 1 dB; with a 2 kHz cap, C7 and above read one octave low. |
| No lower lag limit in MPM | Lags beyond half the window ignored | A real laptop capture produced bogus 11–14 Hz readings from room noise. |
| pitchy `findPitch()` | pitchy `Autocorrelator` + in-house zero-allocation peak picking | `findPitch()` allocates on every call. |
| pitchy is 0BSD | pitchy 4.1.0 is MIT | Per its published `LICENSE`. |

## Getting started

Requires Node 22+.

```sh
npm install
npm run dev          # http://localhost:5173/  (Debug Capture at /debug/)
npm test             # Vitest: DSP accuracy, filters, math, capture format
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
