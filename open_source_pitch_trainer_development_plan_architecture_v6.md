# Open-Source Pitch & Ear Trainer — Development Plan & Architecture (v6)

## 1. Project Overview, Pedagogy & Guiding Principles

This project is a **100% client-side, MIT-licensed, offline-capable open-source web application (PWA)** designed to train musical relative pitch and vocal intonation reliably on everyday smartphone and laptop microphones.

### Core Scope (Strict v1 Boundaries)

To keep the repository lean, testable, and contributor-friendly, v1 delivers two focused practice modes across incremental Phase 1 milestones:

1. **Mode 1 — Ear Training (Intervals, Note-in-Key & Chords):** Plays harmonically rich piano audio and asks the user to identify what they heard.

   * **Intervals First (Phase 1a):** Interval Identification is the default beginner track—it directly trains relative pitch and requires no absolute-pitch ability.

   * **Key-Contextual Anchoring (Phase 1b):** Note-in-Key plays the active key's **tonic chord or short** $I\text{--}IV\text{--}V\text{--}I$ **cadence** before each prompt (never a hardcoded `C4`), with an optional toggle to disable the anchor for advanced users. Chord Quality identification builds on the same self-hosted piano engine.

   * **Local Persistence (Phase 1b):** Tracks per-interval, per-note, and per-chord accuracy locally in `localStorage`.

2. **Mode 2 — Hold the Note (Real-Time Vocal Pitch Trainer):** Prompts the user to sing and sustain a target note for as long as possible, providing color-blind-accessible feedback (`Flat`, `In Tune`, `Sharp`) via spatial needle position, directional icons, and text labels, with personal-best hold streaks persisted in `localStorage`.

### Architectural Principles

* **True Zero-Infrastructure & Single-Owner Offline Caching:** All audio playback, DSP, and pitch estimation run locally in the browser. Piano samples are self-hosted within a strict size budget and cached solely by **Workbox precache** (with `smplr`'s `CacheStorage` disabled), preventing dual-cache drift and third-party CDN dependencies.

* **Unified, Deterministic TypeScript DSP Core:** All biquad filtering, ring buffering, spectral diagnostics, and `pitchy` calls live inside a zero-DOM TypeScript class (`src/audio/dspCore.ts`) bundled directly into the `AudioWorklet` by Vite and driven by the Web Audio clock (`currentFrame / sampleRate`). Vitest executes the **exact DSP code** shipped to browsers.

* **Evidence-Driven Calibration (Milestone 0 First):** Rather than guessing thresholds for low-gain laptops, iOS mic routing, or OS speech suppression, a standalone **Debug Capture** page ships as **Milestone 0** (the very first deployable artifact of Phase 1a) so real-device captures supply empirical data immediately.

## 2. Technology Stack, Asset Budget & Licensing

| Layer | Choice (Committed) | License | Rationale |
| ----- | ----- | ----- | ----- |
| **Build & UI** | Vite + React + TypeScript | MIT | Strict typing for DSP math, native `AudioWorklet` bundling via `?worker&url`, static GitHub Pages builds |
| **Audio Playback** | `smplr` (self-hosted local samples) + Web Audio additive drone synth | MIT (code); verify sample license in `THIRD_PARTY_LICENSES.md` | Single committed sample engine (`smplr`). Piano harmonics enable reliable pitch perception on phone speakers via the missing fundamental. Continuous headphone drones use a zero-asset additive synth (decaying piano samples cannot sustain) |
| **Sample Budget & Codec** | 1 velocity layer, sampled every minor third across `C3`–`C6` ($13$ files, $\approx 220\text{--}380\text{ KB}$ total), encoded as **MP3 (`.mp3`) or AAC (`.m4a`)** | Verified permissive before vendoring | Covers upward octave intervals from roots up to `C5` cleanly; MP3/AAC are universally supported by `decodeAudioData` across Chromium, Firefox, and Safari/iOS (avoiding Opus/WebM Safari gaps) |
| **Music Theory** | `tonal` | MIT | Pure TypeScript utilities for intervals, key signatures, cadences, note-to-Hz math, and chords |
| **Pitch Detection** | `pitchy` | **0BSD** (Zero-Clause BSD) | Lightweight McLeod Pitch Method (MPM) ES module; 0BSD is fully compatible with MIT |
| **Offline PWA** | `vite-plugin-pwa` (Workbox) | MIT | Single cache owner for app bundle, bundled worklet, and vendored piano samples (`smplr` `CacheStorage` disabled) |
| **Testing** | Vitest + Playwright (Chromium & WebKit) | MIT / Apache-2.0 | Vitest runs synthetic raw-PCM and real-voice regression tests against `DspCore`; Playwright verifies the real bundled `AudioWorklet` in browser runtimes |
| **Project License** | MIT | MIT | Permissive open-source license with zero copyleft conflicts |

## 3. Six-Layer Accuracy Threat Model

Every factor that degrades pitch accuracy—or causes valid sung notes to drop out—maps to one of six layers:

| Layer | Accuracy Threat | Failure Mode | Architectural Mitigation |
| ----- | ----- | ----- | ----- |
| **1. Environment** | Steady fan, AC, or broadband room noise | Triggers false readings during silence or corrupts quiet notes | Count-based unvoiced noise-floor tracker (last $N = 250$ unvoiced frames, frozen during playback lock) + Schmitt-trigger hysteresis gates |
| **1. Environment** | Periodic $50/60\text{ Hz}$ electrical mains hum (and $100/120/150/180\text{ Hz}$ harmonics) | Periodic hum scores high clarity, passes the voiced gate as `G2`–`B2`, and bypasses unvoiced noise tracking; blind caching could mute real singing near a hum frequency | **Stationarity hum detector with fast-reconfirm session memory:** sustained voiced pitch within $\pm 15\text{ cents}$ of a $50/60\text{ Hz}$ multiple with $< 2\text{ cents}$ spread for $> 1.5\text{ s}$ is suppressed, folded into `noiseFloorRms`, and cached; cached buckets still require $< 2\text{ cents}$ spread, shortened to $200\text{ ms}$ |
| **1. Environment** | Room reverb, reference playback bleed & drone bleed | Mic scores the app's own reference playback (including $100\text{--}250\text{ ms}$ output latency), or scores the continuous drone (often an octave up on phone speakers) if the user enables "Using headphones" while on speakers | Frame-start half-duplex lock comparing `frameStartMs` ($= \text{timestampMs} - \text{windowMs}$) against `scheduledEnd + outputLatency + baseLatency + inputLatencyEst + cooldown` (freezing noise tracker); **octave-folded drone bleed guard** ($\pm 2.5\text{ cents}$ of drone $\bmod\ 1200\text{ cents}$, $< 2\text{ cents}$ spread for $\ge 1.0\text{--}1.5\text{ s}$) |
| **2. Hardware** | Bluetooth headsets in HFP/SCO voice mode ($8\text{ kHz}$ narrowband or $16\text{ kHz}$ wideband) | Strips audio above $\sim 4\text{--}8\text{ kHz}$, forces voice DSP, and degrades Mode 1 audio if mic stays open | Mode-2-only mic lifecycle (stop tracks on exit); diagnostic $> 8.5\text{--}9\text{ kHz}$ 4th-order HPF check on spoken `"Say 'test'"`; desktop input-device picker (`enumerateDevices`); iOS AirPods mic-routing verified on real hardware in Phase 1a |
| **2. Hardware** | Smartphone MEMS bass roll-off ($-15\text{ to }-20\text{ dB}$ at `C2`) | Weak or missing bass fundamental causes $+1\text{ octave}$ jumps | $35\text{--}40\text{ Hz}$ HPF (preserves `C2`) + $4096$-sample window + window-derived octave-jump guard ($\ge \text{windowMs} + 75\text{ ms}$, strictly $< \text{graceMs}$) |
| **2. Hardware** | Microphone clipping & OS/hardware limiters | Hard-clipped peaks or limiter flat-tops below $1.0$ distort harmonics; post-LPF checks suffer Gibbs ringing; loose flat-top checks false-trigger on loud `C2` sines | **Pre-filter** clipping detector on raw input samples: flag $|s| \ge 0.95$ **or** flat-top runs of $\ge 6$ consecutive samples $> 0.85$ with $|\Delta s| < 10^{-5}$ (verified safe on loud $0.75$-amplitude `C2` sine) |
| **2. Hardware** | Phone speaker bass roll-off (below $\sim 300\text{--}500\text{ Hz}$) | Low pure tones become inaudible on mobile speakers | Harmonically rich piano samples (`C3`–`C6`) and harmonic additive drone so listeners perceive pitch via the **missing fundamental** |
| **3. Pre-Capture OS** | iOS/macOS Voice Isolation; Windows/Android OEM DSP; iOS silent switch | Mutes sustained vowels; iOS silent switch silences Mode 1 or reroutes Mode 2 output quietly | `navigator.audioSession.type` switching on Safari (`playback` vs. `play-and-record`); empirical OS-suppression detector (*hypothesis pending Milestone 0 debug captures*) |
| **4. Browser Stack** | Default WebRTC AEC, noise suppression, and AGC | Cuts sustained notes and shifts gain unpredictably | Request all three flags `false`; inspect `track.getSettings()` treating `undefined` as `'unknown'` (never `'disabled'`) |
| **4. Browser Stack** | Sample-rate mismatch ($44.1\text{ vs. }48\text{ kHz}$) & clock drift | Hardcoded sample rate causes $\approx 147\text{ cent}$ error; main-thread `currentTime` or `setTimeout` drifts from capture time | Read live `sampleRate` and `currentFrame / sampleRate` inside `AudioWorkletProcessor`; evaluate half-duplex locks strictly against frame timestamps |
| **4. Browser Stack** | Audio-thread overruns, Worklet runtime incompatibilities & React re-render storms | Running $4096$-sample MPM inside $2.67\text{ ms}$ callbacks can glitch on low-end Android; bundled worklets can fail at `addModule()`; $\sim 94\text{ Hz}$ React state causes jank | Zero per-hop allocations in `DspCore` + $1024$-sample hop fallback (recomputing $1.5\text{ Hz}$ LPF coefficients on hop switch); Playwright real-browser `addModule()` smoke test; non-React telemetry store + `requestAnimationFrame` Canvas/CSS meter |
| **5. DSP & Math** | Overlapping frame contamination ($87.5\%$ overlap at $4096/512$) & octave wrap-around | A $20\text{ ms}$ glitch contaminates $\sim 105\text{ ms}$ of hops; a $40\text{ ms}$ burst contaminates $\sim 125\text{ ms}$; folding octaves before filtering causes $\pm 600\text{ cent}$ discontinuities | Clarity gate catches transient clicks; median smooths display noise only; octave guard $= \text{windowMs} + 75\text{ ms}$ ($\approx 161\text{--}168\text{ ms}$); run all guards/filters on **absolute continuous pitch** and fold octaves last |
| **6. Human Voice** | Natural vocal vibrato ($\pm 15\text{--}50\text{ cents}$ at $5\text{--}7\text{ Hz}$) & onset scoop | Raw pitch fails trained singers; short spread gates fail under vibrato; slope gates open prematurely once a scoop flattens | Default $1.5\text{ Hz}$ 2nd-order Butterworth LPF on scoring path ($\approx 150\text{ ms}$ group delay, cuts $6\text{ Hz}$ vibrato to $\approx 6.2\%$); **fixed** $400\text{ ms}$ **settle + trailing** $170\text{ ms}$ **mean seeding** with **retroactive hold-timer credit**; freeze state during grace dropouts |

## 4. End-to-End Audio Signal & UI Architecture

All DSP runs off the main thread inside a Vite-bundled `AudioWorkletNode`, synchronized to the Web Audio clock and bridged to a non-React telemetry store.

```text
[Physical Voice + Room Acoustics]
        |
        v
[Mic Lifecycle Manager (Mode 2 Only)]
   |-- Desktop: optional input device selector via enumerateDevices() (allows Bluetooth A2DP out + built-in mic in)
   |-- iOS Safari: navigator.audioSession.type = 'play-and-record' (restores 'playback' on Mode 1)
   |-- getUserMedia({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, deviceId })
   |-- Inspect track.getSettings() (map to 'disabled' | 'enabled' | 'unknown')
        |
        v
[Vite-Bundled AudioWorkletNode: import workletUrl from './pitchWorklet.ts?worker&url']
   |-- Clock: timestampMs = (currentFrame / sampleRate) * 1000
   |-- Preallocated scratch buffers (zero per-hop allocations; 512-sample default hop, 1024-sample low-end fallback)
   |-- Pre-Filter Clipping Detector (raw input): |s| >= 0.95 OR >= 6 consecutive flat-top samples > 0.85 (|delta| < 1e-5)
   |-- Optional Diagnostic Tap (Pre-LPF, active only during HFP check when sampleRate >= 22050):
   |     4th-Order Butterworth HPF (>8.5-9 kHz) or one-shot 512-pt FFT on spoken "Say 'test'"
   |-- TypeScript Biquad #1: 2nd-Order Butterworth HPF (35-40 Hz, Q = 0.707) -> DC & thump removal (preserves C2)
   |-- TypeScript Biquad #2: 2nd-Order Butterworth LPF (2000 Hz, Q = 0.707)  -> Strips breath & consonant sibilance
   |-- Sliding Ring Buffer (4096 samples) -> Post-filter RMS, pitchy MPM Frequency + Clarity
   |-- Connected to GainNode(0) -> destination (prevents WebKit suspension of unconnected worklets)
        |
        v (postMessage at ~94 Hz or ~47 Hz fallback)
[Main Thread Post-Processing & External Telemetry Store (Non-React)]
   |-- Frame-Start Half-Duplex Lock: (timestampMs - windowMs) < unlockTimeMs -> drops frames & FREEZES noise tracker
   |-- Stationarity Guards:
   |     1. Mains-Hum Guard (50/60 Hz multiples, <2c spread: 1.5 s first time, 200 ms when cached for session)
   |     2. Octave-Folded Drone Bleed Guard (when "Using headphones" + drone active: +/-2.5c mod 1200, <2c spread >=1.0-1.5s)
   |-- Count-Based Unvoiced Noise Tracker (last N=250 unvoiced frames) + Hysteresis Gates (RMS, Clarity & 65-1500 Hz range)
   |-- Absolute Continuous Pitch Path (fold octaves LAST):
   |     |-- Display: Clarity gate + short time-based median smoothing + window-derived octave guard (windowMs + 75 ms < graceMs)
   |     |-- Scoring: 1.5 Hz 2nd-order Butterworth LPF (fixed 400 ms settle -> 170 ms mean seed; retroactive timer credit; frozen in grace)
   |-- Final Scoring: Modulo-1200 octave folding (if Octave-Agnostic ON) -> Flat / In Tune / Sharp + Hold Timer
        |
        +---> [requestAnimationFrame Loop] --> Canvas / CSS-Transform PitchMeter (60 fps, zero React renders)
        +---> [Coarse Event Callbacks]     --> React UI State (streaks, coarse timers, diagnostic banners)
```

### Vite Bundling, Base Path & PWA Update Safety

* **Worklet Bundling:** Never use `new URL('./pitchWorklet.ts', import.meta.url)` inside `audioWorklet.addModule()`—Vite treats that as a raw static asset outside `new Worker()`, copying uncompiled TypeScript without bundling `pitchy`. Instead:

  * Configure `worker: { format: 'es' }` in `vite.config.ts`.

  * Import via `import workletUrl from './pitchWorklet.ts?worker&url'` and pass `workletUrl` to `audioContext.audioWorklet.addModule(workletUrl)`.

* **GitHub Pages Base-Path & Runtime Verification:** Configure `base: '/<repo-name>/'` for Pages builds and verify in CI using **Playwright against `vite build` + `vite preview`** (never dev server alone, and never HTTP `200 OK` alone) that the bundled worklet actually executes inside `AudioWorkletGlobalScope`, sample URLs resolve relative to `import.meta.env.BASE_URL`, and the PWA service worker registers with scope `/<repo-name>/`.

* **Single Cache Owner & Atomic Updates:** Workbox precache owns the app bundle, bundled worklet, and piano samples; `smplr`'s internal `CacheStorage` is disabled. Use `registerType: 'prompt'` (or coordinated reload on `controllerchange`) so an older cached worklet can never execute alongside a newer main-thread bundle.

## 5. Module-by-Module Engineering Blueprint

### Module A: Mobile-Safe Mic Lifecycle & Frame-Start Half-Duplex Lock (`src/audio/micSession.ts`)

1. **Strict Mode-2 Lifecycle:** Acquire `getUserMedia` only on entering Mode 2; immediately call `track.stop()` and disconnect nodes when leaving Mode 2 or backgrounding the tab so Bluetooth headsets revert to high-quality A2DP stereo for Mode 1.

2. **iOS Safari `audioSession` Management:** Feature-detect `'audioSession' in navigator`. Set `navigator.audioSession.type = 'playback'` before Mode 1 playback (prevents hardware silent switch muting), `'play-and-record'` before Mode 2 `getUserMedia`, back to `'playback'` on Mode 2 exit, and `'auto'` on teardown.

3. **Input Device Selection & Bluetooth Handling:**

   * **Desktop:** Expose a compact microphone picker using `navigator.mediaDevices.enumerateDevices()` and pass the chosen `deviceId` to `getUserMedia`, allowing users to keep Bluetooth headphones on A2DP output while singing into the laptop's built-in mic.

   * **iOS Safari:** Do not hard-code unverified assumptions about AirPods mic-switching in Safari; verify actual `enumerateDevices()` behavior with AirPods on a physical iPhone during the Milestone 0 / Phase 1a checklist and tailor copy based on observed behavior.

4. **Honest Settings Inspection:** Map `track.getSettings()` flags (`echoCancellation`, `noiseSuppression`, `autoGainControl`) to `'disabled' | 'enabled' | 'unknown'`. Never treat `undefined` as `'disabled'`.

5. **Frame-Start Half-Duplex Lock (Latency-Aware):**
   Compute the unlock threshold in audio-clock seconds when scheduling any reference note:

   $$\text{unlockTimeSec} = \text{scheduledEndSec} + \text{outputLatencySec} + \text{baseLatencySec} + \text{inputLatencyEstSec} + \text{cooldownSec}$$

   * Read `audioContext.outputLatency` where supported; if `undefined` or `0` (unreported route or older Safari), substitute a conservative $200\text{ ms}$ fallback alongside `audioContext.baseLatency ?? 0` and a $30\text{ ms}$ input-buffer estimate.

   * Evaluate each incoming worklet frame using its **analysis window start** (`frameStartMs = frame.timestampMs - windowMs`), never `frame.timestampMs` or main-thread `AudioContext.currentTime`. Any frame with `frameStartMs < unlockTimeSec * 1000` is discarded **and freezes `noiseTracker` updates** so piano decay tails never inflate `noiseFloorRms`.

### Module B: Pure-TypeScript DSP Core & Bundled Worklet (`src/audio/biquad.ts`, `src/audio/dspCore.ts`, `src/audio/pitchWorklet.ts`)

* **Audio-Thread Budget & Zero Allocations:** At $48\text{ kHz}$, each $128$-frame `process()` call has a $2.67\text{ ms}$ deadline. Preallocate the circular buffer (`Float32Array(4096)`), the unwrapped contiguous analysis buffer (`Float32Array(4096)`), and `pitchy`'s internal detector buffer in the constructor so zero heap allocations occur per hop.

* **Adaptive Hop Fallback:** Default `hopSize = 512` ($\approx 10.7\text{ ms}$ at $48\text{ kHz}$, $\approx 94\text{ Hz}$). Support switching to `hopSize = 1024` ($\approx 21.3\text{ ms}$, $\approx 47\text{ Hz}$) via setting or automatic overrun fallback on low-end Android devices—notifying `pitchTracker` so downstream control-rate filter coefficients are recomputed cleanly.

* **Pre-Filter Clipping & Flat-Top Detection:** Run on the **raw input samples before biquad filtering** (avoiding post-LPF Gibbs ringing):

  * Track `rawPeak = max(|s|)`; flag hard clipping at `rawPeak >= 0.95`.

  * Track consecutive flat-top runs: flag limiter clipping if $\ge 6$ consecutive raw samples satisfy $|s| > 0.85$ and $|s_n - s_{n-1}| < 10^{-5}$. (Tightened so a loud, clean $0.75$-amplitude `C2` bass sine never false-triggers.)

* **Core Filter Chain:**

  1. Direct Form II Transposed 2nd-order Butterworth **HPF at** $35\text{--}40\text{ Hz}$ ($Q = 0.707$) for DC offset and handling thumps without attenuating `C2` ($65.4\text{ Hz}$).

  2. Direct Form II Transposed 2nd-order Butterworth **LPF at** $2000\text{ Hz}$ ($Q = 0.707$) to strip breath air and consonant sibilance.

  3. Compute post-filter `rms` on the bandpassed buffer so sub-$40\text{ Hz}$ handling thumps do not trip the voiced gate.

* **Wideband Bluetooth Diagnostic Tap (Pre-LPF, Diagnostic Only):** Active only during the optional Bluetooth check when `sampleRate >= 22050`. Uses a **4th-order Butterworth HPF** (two cascaded 2nd-order biquads at $8.5\text{--}9\text{ kHz}$) or a one-shot $512$-point FFT to prevent loud $200\text{--}1000\text{ Hz}$ vocal energy from leaking into the high-band energy ratio.

* **Deterministic Frame Output:** Emits `{ timestampMs: (currentFrame / sampleRate) * 1000, windowMs, hopSize, frequencyHz, clarity, rms, rawPeak, isClipping, highBandRatio }`.

### Module C: Count-Based Noise Gating, Stationarity Guards & Optional Diagnostic (`src/audio/noiseTracker.ts`, `src/audio/calibrator.ts`)

#### 1. Count-Based Unvoiced Noise-Floor Tracker + Hysteresis

* Maintains a fixed-capacity ring buffer of the **last** $N = 250$ **unvoiced frames** ($\text{clarity} < 0.70$) rather than a wall-clock window, so holding a note for $10+$ seconds never empties the noise-floor estimate.

* **Frozen** whenever the frame-start half-duplex playback lock is active.

* Starts with a very low conservative floor (`minFloor = 0.001`) so low-gain laptop mics with AGC off aren't cut off; finalize the default floor empirically using Milestone 0 `debugCapture` recordings.

* **Schmitt-Trigger Hysteresis (Range-Checked in Both States):**

  * **Enter Voiced:** $\text{clarity} \ge 0.90$ **AND** $\text{rms} \ge \text{gateOn}$ ($\max(\text{noiseFloorRms} \times 2.5,\ \text{minFloor})$) **AND** $65\text{ Hz} \le f \le 1500\text{ Hz}$.

  * **Remain Voiced:** $\text{clarity} \ge 0.80$ **AND** $\text{rms} \ge 0.70 \times \text{gateOn}$ **AND** $65\text{ Hz} \le f \le 1500\text{ Hz}$.

#### 2. Stationarity Mains-Hum Guard (Fast-Reconfirm Session Memory)

* Track voiced frames landing within $\pm 15\text{ cents}$ of $50, 60, 100, 120, 150,\text{ or }180\text{ Hz}$.

* If the running pitch spread stays $< 2\text{ cents}$ continuously for $> 1.5\text{ s}$, classify that frequency bucket as **mains hum**: suppress voiced scoring, fold its RMS into `noiseFloorRms`, and cache the bucket for the session.

* **No Blind Muting on Cached Buckets:** When a cached hum bucket reappears later in the session, keep the $< 2\text{ cents}$ spread check active—simply shorten its confirmation window from $1.5\text{ s}$ to $200\text{ ms}$. Returning appliance hum is suppressed almost immediately, while a slightly flat singer (or a shifted note under Phase 3's $A_4 = 445\text{ Hz}$ tuning) is never accidentally muted.

* Expose a test-only `disableHumGuard` flag if needed for pure synthetic sine sweeps at $100/120\text{ Hz}$.

#### 3. Octave-Folded Drone Bleed Stationarity Guard

* Rename the Mode 2 override toggle to **"Using headphones"** (accurate for both wired headphones and desktop Bluetooth output + laptop mic).

* Whenever the continuous drone is active, run the stationarity check against the active drone frequency **after modulo-$1200$ octave folding**: if detected pitch stays within $\pm 2.5\text{ cents}$ of the drone pitch class with $< 2\text{ cents}$ spread for $\ge 1.0\text{--}1.5\text{ s}$, suppress scoring and surface a non-blocking banner (*"Hearing the drone through your mic—use headphones when practicing with a drone"*). Folding ensures phone speakers that drop the drone's fundamental and radiate its 2nd harmonic an octave up are still caught.

#### 4. Optional Room & Mic Diagnostic (Phase 2)

Never blocks Mode 2 startup; triggered manually from Settings / Diagnostics:

* **Spoken Wideband HFP Check (Primary Signal):** Prompt the user to **"Say 'test'"** (the sibilant `/s/` produces strong $> 8.5\text{ kHz}$ energy, unlike a silent room or pure vowel). If `sampleRate >= 22050` and pre-LPF $> 8.5\text{--}9\text{ kHz}$ energy remains near zero during speech, flag probable Bluetooth HFP ($8\text{ kHz}$ narrowband or $16\text{ kHz}$ wideband).

* **Silence + Steady Voice Check:** Measures $\text{SNR}_{\text{dB}} = 20 \log_{10}(\text{voiceRms} / \max(\text{noiseFloorRms}, 10^{-5}))$, pre-filter clipping headroom, and post-note room reverb decay.

* **OS Suppression Detector (*Unconfirmed Hypothesis*):** Treated explicitly as an **unconfirmed hypothesis** until Milestone 0 real-device `debugCapture` clips confirm how current iOS, Android, and Windows DSP actually shape sustained-vowel envelopes.

### Module D: Absolute-Pitch Guards & Vibrato-Fair Scoring (`src/audio/pitchTracker.ts`, `src/audio/scoringEngine.ts`)

#### 1. Absolute Continuous Pitch First, Octave Folding Last

Convert every detected frequency $f$ into **continuous absolute cents** relative to $A_4 = 440\text{ Hz}$:

$$\text{absCents} = 1200 \times \log_2\left(\frac{f}{440}\right)$$

Run the display median filter, octave-jump continuity guard, and $1.5\text{ Hz}$ Butterworth vibrato filter strictly on **`absCents`** so octave boundaries never introduce $\pm 600\text{ cent}$ wrap-around discontinuities. Compute target error and optional modulo-$1200$ octave folding **last**, right before UI rendering and tolerance scoring:

$$\text{errorCents} = \text{absCents} - \text{targetAbsCents}$$

$$\text{foldedCents} = \left(((\text{errorCents} + 600) \bmod 1200) + 1200\right) \bmod 1200 - 600$$

#### 2. Overlap-Derived Guards & Grace-Period Invariant

* **Click Rejection:** Handled by the **clarity gate**, *not* by the median filter.

* **Display Smoothing:** A short time-based median ($50\text{--}75\text{ ms}$) smooths frame-to-frame micro-jitter on the visual needle only.

* **Window-Derived Octave-Jump Guard:**

  $$\text{octaveConfirmMs} = \left\lceil \frac{\text{windowSize}}{\text{sampleRate}} \times 1000 + 75 \right\rceil$$

  Yields $\approx 161\text{ ms}$ at $48\text{ kHz}$ and $\approx 168\text{ ms}$ at $44.1\text{ kHz}$—safely longer than a $40\text{ ms}$ burst plus window overlap, and invariant to hop size (`512` vs. `1024`).

* **Grace-Period Invariant:** Define `graceMs = Math.max(200, octaveConfirmMs + 40)` and enforce `octaveConfirmMs < graceMs` via unit test so octave confirmation never outlives the hold grace period.

#### 3. Vibrato-Centered Scoring Path (Default)

* **Filter Spec & Hop-Switch Reconfiguration:** Pass guarded `absCents` into a **2nd-order Butterworth LPF at** $f_c = 1.5\text{ Hz}$ (evaluated at control rate $f_{\text{hop}} = \text{sampleRate} / \text{hopSize}$). At $6\text{ Hz}$ vibrato, gain is $\frac{1}{\sqrt{1 + (6 / 1.5)^4}} \approx 6.2\%$, reducing $\pm 50\text{ cent}$ vibrato to $\approx \pm 3.1\text{ cents}$. Whenever `hopSize` switches between `512` and `1024`, **recompute the biquad coefficients for the new** $f_{\text{hop}}$ **and re-seed filter state** to the current filtered value.

* **Acknowledged Group Delay:** A $1.5\text{ Hz}$ 2nd-order Butterworth introduces $\frac{\sqrt{2}}{2\pi \cdot 1.5} \approx 150\text{ ms}$ DC group delay ($\approx 200\text{--}300\text{ ms}$ step settling). Tests enforce an explicit $\le 300\text{ ms}$ **lock-lag budget**.

* **Fixed** $400\text{ ms}$ **Settle + Trailing** $170\text{ ms}$ **Mean Seeding + Retroactive Timer Credit:**
  Rather than trying to detect when a vocal scoop ends via trend/slope thresholds (which open prematurely once the flat tail of a note pulls the window slope down), use a simple fixed settle window:

  1. During note onset, keep the live display needle responsive immediately, while buffering voiced `absCents` frames for a fixed **$400\text{ ms}$** ($\approx 150\text{ ms}$ scoop allowance $+ 85\text{ ms}$ analysis window $+ 170\text{ ms}$ vibrato cycle).

  2. At $400\text{ ms}$, seed the $1.5\text{ Hz}$ Butterworth state (`z1`, `z2`) from the **arithmetic mean of the trailing** $170\text{ ms}$ **of frames** (cleanly past the scoop and spanning one $6\text{ Hz}$ vibrato cycle; leaves $\le \pm 8.5\text{ cents}$ at $5\text{ Hz}$ and $7\text{ Hz}$, which the $1.5\text{ Hz}$ filter pulls to center within $\sim 300\text{ ms}$).

  3. **Retroactive Hold-Timer Credit:** If the seeded pitch at $400\text{ ms}$ lands inside the active tolerance zone, credit the elapsed $400\text{ ms}$ directly onto the hold timer so the streak starts from note onset without feeling delayed. If the seeded pitch is outside the zone, the timer stays at `0.0 s` until the filter enters the zone.

* **Gated/Dropout State Handling:**

  * During a short dropout inside `graceMs`, **freeze** the filter's internal state (`z1`, `z2`) and hold its last output rather than feeding stale or zero samples.

  * After a real dropout exceeding `graceMs`, reset the streak and **re-seed** via the $400\text{ ms}$ fixed settle on the next note.

* **Tiers & Dual Readout:** Live needle renders responsive median-smoothed pitch; hold timer scores against the $1.5\text{ Hz}$ Butterworth center by default (with an optional *"Strict Instantaneous Pitch"* drill toggle). Tolerance tiers: Beginner ($\pm 30\text{ cents}$), Standard ($\pm 20\text{ cents}$, default), Pro ($\pm 10\text{ cents}$).

### Module E: Audio Playback & Synthesized Drone (`src/audio/audioPlayer.ts`)

* **Piano Playback (`smplr`):** Uses self-hosted MP3/AAC samples across `C3`–`C6` (minor-third grid, $13$ files, $\approx 220\text{--}380\text{ KB}$) with `CacheStorage` disabled. Supports single notes, intervals up to an octave from roots up to `C5`, chords, and Mode 1b key cadences ($I\text{--}IV\text{--}V\text{--}I$).

* **Continuous Drone ("Using headphones" Mode):** Implemented via a lightweight Web Audio **additive synthesizer** (fundamental + 2nd, 3rd, and 4th harmonics through a warm low-pass filter with $15\text{ ms}$ fade-in/out)—infinite sustain at zero sample cost.

### Module F: Standalone Debug Capture (`src/audio/debugCapture.ts` — Milestone 0)

* Ships first as a deployable diagnostic page at `/debug` (and later linked from Settings): records raw pre-filter mono PCM WAV ($5\text{ s}$) plus a JSON snapshot (`track.getSettings()`, `enumerateDevices()` labels/counts, `AudioContext.sampleRate`, `outputLatency`, `baseLatency`, `navigator.audioSession?.type`, active `hopSize`, `noiseFloorRms`, and `PitchTelemetryFrame[]`).

* Includes an explicit privacy notice (files stay local until attached to an issue) and an opt-in **"Donate this clip as a CC0 test fixture"** checkbox writing `license: "CC0-1.0"` into the exported JSON metadata.

### Module G: Accessible UI & Progress Persistence

* **`PitchMeter.tsx`:** Driven by `requestAnimationFrame` reading `telemetryStore` directly (zero React re-renders per hop). Combines needle position, directional symbols (`▲ Higher`, `● In Tune`, `▼ Lower`), numeric cent offset, and text status so color is never the sole indicator.

* **`progressStore.ts` (Phase 1b):** Stores Mode 1 per-interval/note/chord accuracy, Mode 2 best hold times, and Phase 1b settings. Concert tuning (`a4Hz` $430\text{--}450\text{ Hz}$) is omitted from the schema until Phase 3 adds the setting UI.

## 6. Repository Structure

```text
pitch-trainer/
├── public/
│   ├── samples/
│   │   └── piano/                  # Self-hosted MP3/AAC samples (1 velocity layer, minor 3rds C3-C6, 13 files)
│   └── manifest.webmanifest        # PWA manifest (Phase 1b)
├── src/
│   ├── audio/                      # Framework-free TypeScript audio & DSP core
│   │   ├── biquad.ts               # Direct Form II Transposed 2nd-order & cascaded 4th-order Butterworth filters
│   │   ├── dspCore.ts              # Zero-allocation DSP: pre-filter clip/flat-top, 35-40 Hz HPF, 2 kHz LPF, pitchy
│   │   ├── pitchWorklet.ts         # Thin AudioWorkletProcessor importing DspCore (bundled via ?worker&url)
│   │   ├── micSession.ts           # Mode-2-only mic, desktop picker, iOS audioSession, frame-start latency lock
│   │   ├── noiseTracker.ts         # Count-based unvoiced tracker (lock-frozen), hysteresis, hum & octave-folded drone guards
│   │   ├── pitchTracker.ts         # Absolute-pitch guards, octaveConfirmMs < graceMs, 400 ms fixed-settle 1.5 Hz LPF
│   │   ├── pitchMath.ts            # Hz <-> absCents, final octave folding, pure music math
│   │   ├── audioPlayer.ts          # Self-hosted smplr piano (CacheStorage off), cadence player & additive drone
│   │   ├── debugCapture.ts         # Milestone 0: 5s local WAV + JSON telemetry exporter with opt-in CC0 metadata
│   │   └── calibrator.ts           # Optional Phase 2 room diagnostic ("Say 'test'" HFP check, SNR, reverb)
│   ├── state/
│   │   ├── telemetryStore.ts       # Non-React mutable store for worklet telemetry
│   │   └── progressStore.ts        # localStorage persistence (Phase 1b)
│   ├── components/
│   │   ├── PitchMeter.tsx          # rAF-driven Canvas/CSS gauge (color-blind accessible)
│   │   ├── MicDevicePicker.tsx     # enumerateDevices() input selector
│   │   ├── DebugCapturePage.tsx    # Milestone 0 standalone deployable diagnostic & capture page
│   │   ├── CalibrationModal.tsx    # Phase 2 optional diagnostic UI
│   │   └── DiagnosticsBanner.tsx   # Non-blocking clipping, drone-bleed & HFP guidance
│   ├── modes/
│   │   ├── EarQuiz.tsx             # Mode 1: Intervals (1a), Note-in-Key w/ tonic cadence & Chords (1b)
│   │   └── PitchHold.tsx           # Mode 2: Hold-the-note trainer & streak HUD
│   ├── App.tsx
│   └── main.tsx
├── tests/
│   ├── fixtures/
│   │   └── vocals/                 # Curated CC-licensed real singing excerpts + ground-truth f0 CSVs
│   ├── pitchMath.test.ts           # Unit tests for cents math, octave folding & octaveConfirmMs < graceMs
│   ├── syntheticAccuracy.test.ts   # Raw-PCM sweeps, hum-only, octave drone-bleed, C2 clip safety, glitches & 5-7 Hz vibrato
│   ├── realVoiceRegression.test.ts # Time-aligned Vocadito ground-truth regression tests
│   └── e2e/
│       └── workletSmoke.spec.ts    # Playwright Chromium (--autoplay-policy=no-user-gesture-required) & WebKit test
├── .github/
│   └── workflows/
│       ├── ci.yml                  # Typecheck + Vitest + vite build + Playwright worklet smoke test
│       └── deploy.yml              # Static PWA build deployed to GitHub Pages
├── vite.config.ts                  # worker: { format: 'es' }, GitHub Pages base path, Workbox config
├── LICENSE                         # MIT License
├── THIRD_PARTY_LICENSES.md         # Licenses for vendored piano samples & vocal test fixtures
└── README.md
```

## 7. Verification, Real-Voice Regression & Browser E2E Plan

### Automated Vitest Suite (Shipped in Phase 1a)

Every test feeds raw PCM samples directly into `DspCore` and `pitchTracker` using simulated audio-clock timestamps:

1. **Clean Pitch Sweep & Hop-Switch Stability (`syntheticAccuracy.test.ts`):**

   * Synthesize pure sine and harmonic-rich sawtooth waves across `E2` ($82.4\text{ Hz}$) to `C6` ($1046.5\text{ Hz}$) at $44.1\text{ kHz}$ and $48\text{ kHz}$ (at both $512$- and $1024$-sample hops). Assert error stays within $\pm 2\text{ cents}$.

   * Verify switching mid-note from `512` to `1024` hop recomputes $1.5\text{ Hz}$ Butterworth coefficients and maintains continuous tracking without a transient jump.

   * Assert `octaveConfirmMs < graceMs` at both $44.1\text{ kHz}$ and $48\text{ kHz}$.

2. **Severe Smartphone Bass Roll-Off & Missing Fundamental:**

   * Synthesize `C2` ($65.4\text{ Hz}$) and `E2` ($82.4\text{ Hz}$) with the fundamental attenuated by $-15\text{ dB}$ **and** $-20\text{ dB}$ relative to upper harmonics. Assert `DspCore` locks onto the true fundamental with zero octave jumps.

   * Synthesize a **missing-fundamental** `E2` ($0\%$ fundamental, harmonics 2–6 only) and verify fundamental recovery without jumping to `E3`.

3. **Noise-Floor, Hysteresis, Pre-Filter Clipping, Hum-Only & Octave-Folded Drone-Bleed Rejection:**

   * **Hum-Only + Fast-Reconfirm Cache Test:** Feed $50/60\text{ Hz}$ mains hum plus $100/120/180\text{ Hz}$ harmonics into a silent room. Assert the stationarity hum guard suppresses voiced frames after $1.5\text{ s}$, caches the bucket, suppresses a returning hum after $200\text{ ms}$, and does **not** mute a vibrato/wavering voice ($\ge 5\text{ cents}$ spread) singing near that cached frequency.

   * **Octave-Folded Drone-Bleed Test:** Feed both a fundamental drone tone and a $+1\text{ octave}$ harmonic-only drone tone matching the active drone pitch class; assert scoring is suppressed and the bleed warning fires within $1.5\text{ s}$ in both cases.

   * **Pre-Filter Clipping & Loud `C2` Safety Test:** Feed hard-clipped ($\pm 1.0$) and OS-limiter flat-topped ($\pm 0.88$ for $\ge 6$ samples) waveforms and assert `isClipping === true`; feed a clean, loud `C2` ($65.4\text{ Hz}$) sine at $0.75$ amplitude and assert `isClipping === false`.

   * **Long-Hold Noise Buffer & Range-Checked Hysteresis Test:** Verify holding a voiced note for $10\text{ s}$ does not empty the $N = 250$ unvoiced noise buffer, and that out-of-range frequencies ($< 65\text{ Hz}$ or $> 1500\text{ Hz}$) drop out of remain-voiced cleanly.

   * **Frame-Start Playback Lock Test:** Verify frames whose `timestampMs - windowMs` overlaps `scheduledEnd + outputLatency + cooldown` are rejected and `noiseFloorRms` stays frozen.

4. **Raw-PCM Glitch, Octave Burst, $5\text{--}7\text{ Hz}$ Multi-Phase Vibrato Seeding & Retroactive Credit:**

   * Inject $20\text{ ms}$ broadband clicks and $40\text{ ms}$ octave-error bursts directly into the **raw PCM waveform** on top of a $440\text{ Hz}$ signal modulated with $\pm 50\text{ cent}$ vibrato and an initial $100\text{ ms}$ (and $150\text{ ms}$, $200\text{ cent}$) vocal scoop.

   * **Multi-Rate & Multi-Phase Sweep:** Sweep vibrato rates across **$5\text{ Hz}, 6\text{ Hz},\text{ and }7\text{ Hz}$** and six starting vibrato phases ($0^\circ, 45^\circ, 90^\circ, 135^\circ, 180^\circ, 270^\circ$).

   * Assert: (a) the **clarity gate** rejects the click; (b) the window-derived octave guard ($\text{windowMs} + 75\text{ ms}$) rejects the $40\text{ ms}$ octave burst; (c) the **fixed $400\text{ ms}$ settle + trailing $170\text{ ms}$ mean** seeds within **$\pm 10\text{ cents}$** of $440\text{ Hz}$ across all rates and phases and credits the $400\text{ ms}$ hold duration retroactively; (d) residual $1.5\text{ Hz}$ Butterworth wobble stays under $\pm 4\text{ cents}$ at $6\text{ Hz}$; (e) step lock-in meets the $\le 300\text{ ms}$ **lag budget**; and (f) a $150\text{ ms}$ grace dropout freezes filter state cleanly without resetting the streak.

5. **Real-Voice Regression Suite (`realVoiceRegression.test.ts`):**

   * Uses a curated subset of real solo singing clips from **Vocadito** (CC BY 4.0, credited in `THIRD_PARTY_LICENSES.md`) plus any future CC0-donated `debugCapture` clips.

   * **Timestamp Alignment:** Shift predicted timestamps backward by $\frac{\text{windowMs}}{2}$ ($\approx 43\text{ ms}$ at $48\text{ kHz}$) plus causal filter group delay before comparing against frame-level ground-truth $f_0$ annotations.

   * **Strict Metrics:** Track and assert thresholds for **Median Absolute Cent Error (MACE)** (accounting for $\sim 3\text{--}5\text{ cents}$ of human annotation jitter), **RPA at** $\pm 10\text{ cents}$, **RPA at** $\pm 20\text{ cents}$, and **RPA at** $\pm 50\text{ cents}$, while asserting **octave-error rates stay *below*** strict regression ceilings.

### Real-Browser Playwright Worklet Smoke Test (Shipped in Phase 1a CI)

`tests/e2e/workletSmoke.spec.ts` runs against **`vite build` + `vite preview`** configured with `base: '/<repo-name>/'` on headless **Chromium** and **WebKit**:

1. Launch Chromium with **`--autoplay-policy=no-user-gesture-required`** (and/or click a Start button on the harness page) so `AudioContext` resumes immediately instead of hanging in `suspended`.

2. Load the built app at `/<repo-name>/` and verify zero `.ts` asset requests and `200 OK` on piano sample fetches.

3. Instantiate an `AudioContext`, call `audioWorklet.addModule(workletUrl)` on the real production bundle, and connect a `440 Hz` `OscillatorNode` into the worklet. *(On headless Linux WebKit runners where live audio clocks do not advance, run the identical `addModule()` + `440 Hz` oscillator graph inside an `OfflineAudioContext` so the real bundled `AudioWorkletGlobalScope` code still executes end-to-end.)*

4. Assert telemetry reports `440 Hz` within $\pm 2\text{ cents}$.

### Manual Real-Device Release Checklist

* **iPhone (Safari):** Mode 1 playback with hardware silent switch ON (`audioSession.type = 'playback'`); Mode 2 loudspeaker routing under `play-and-record`; **verify actual `enumerateDevices()` & built-in mic selection behavior while AirPods are connected**; Mode 2 $\to$ Mode 1 with AirPods (verify mic stops and A2DP stereo restores); record Milestone 0 `debugCapture` clips.

* **Mid-Range Android (Chrome):** Verify $512$-hop CPU headroom (and $1024$-hop fallback if needed) in quiet room + ceiling fan; test low-volume singing and record `debugCapture` clips.

* **Desktop (Chrome/Firefox):** Test low-gain built-in laptop mic with AGC off; verify `MicDevicePicker` allows Bluetooth headphone output + laptop mic input without triggering HFP; confirm $60\text{ fps}$ smooth `PitchMeter` rendering with zero React re-renders per hop in DevTools.

## 8. Phased Development Roadmap

### Phase 1a — Milestone 0 (First Deployable): Debug Capture & Bundled Worklet

* Initialize Vite + React + TypeScript repository with MIT license, `worker: { format: 'es' }`, GitHub Actions CI, and GitHub Pages deploy workflow.

* Implement `biquad.ts`, `dspCore.ts`, `?worker&url`-bundled `pitchWorklet.ts` (`currentFrame / sampleRate`), and `debugCapture.ts` (5-second local WAV + JSON telemetry exporter with opt-in CC0 donation checkbox).

* Deploy the standalone `DebugCapturePage` to GitHub Pages immediately alongside Playwright `workletSmoke.spec.ts` so real-phone audio captures begin on day one.

### Phase 1a — Core Playable App & Full Accuracy Suite

* Vendor license-verified **MP3/AAC** piano samples across `C3`–`C6` ($13$ files, minor-third grid, $\approx 220\text{--}380\text{ KB}$) and build `audioPlayer.ts` (`smplr` with `CacheStorage` disabled + additive Web Audio drone synth).

* Implement `micSession.ts` (Mode-2-only lifecycle, `MicDevicePicker`, iOS `navigator.audioSession`, frame-start latency-aware half-duplex lock), `noiseTracker.ts` (count-based unvoiced tracker, range-checked hysteresis, fast-reconfirm mains-hum guard, octave-folded drone-bleed guard), and `pitchTracker.ts` (absolute-pitch guards, `octaveConfirmMs < graceMs`, hop-aware $400\text{ ms}$ fixed-settle $1.5\text{ Hz}$ Butterworth LPF with retroactive hold credit).

* Build `telemetryStore.ts`, `PitchMeter.tsx` (`rAF`-driven, color-blind accessible), minimal **Mode 2**, and **Mode 1 (Interval Identification only)**.

* Ship full Vitest suite (`pitchMath.test.ts`, `syntheticAccuracy.test.ts`, and time-aligned `realVoiceRegression.test.ts`).

### Phase 1b: PWA, Persistence & Full Mode 1

* Add `vite-plugin-pwa` with Workbox as the sole cache owner (precaching app bundle, bundled worklet, and vendored `C3`–`C6` MP3/AAC piano samples) and coordinated service-worker updates so an old worklet never pairs with a new main bundle.

* Add `progressStore.ts` (`localStorage` per-interval/note/chord accuracy and Mode 2 best hold streaks).

* Complete Mode 1 with **Note-in-Key** (anchored by the active key's tonic chord or $I\text{--}IV\text{--}V\text{--}I$ cadence) and **Chord Quality** tracks.

### Phase 2: Empirical Diagnostics & Calibration Polish

* Analyze Milestone 0 / Phase 1a real-device `debugCapture` recordings across low-gain laptops, iOS, and Android to finalize empirical `minFloor` values, verify iOS AirPods mic routing, and validate (or discard) the OS-suppression amplitude-clamp hypothesis before shipping automated OS alerts.

* Add the optional `calibrator.ts` diagnostic modal: spoken `"Say 'test'"` $> 8.5\text{--}9\text{ kHz}$ wideband Bluetooth HFP check (4th-order HPF / one-shot FFT), SNR readout, pre-filter clipping check, and reverb decay tuning.

### Phase 3: Contributor-Friendly Enhancements ("Good First Issues")

* Keyboard shortcuts (`Space` to replay prompt, `1–9` / `A–G` keys to answer Mode 1).

* Notation switcher: Western (`C D E`), Solfège (`Do Re Mi`), and Indian Sargam (`Sa Re Ga`).

* Canvas-based scrolling $5\text{ second}$ pitch history trail showing vibrato and vocal stability.

* Web MIDI API input support for answering Mode 1 on a physical MIDI keyboard.

* Concert-pitch reference setting ($A_4 = 430\text{--}450\text{ Hz}$, added to `progressStore` schema here) and optional listen-to-instrument reference tuner.

### Phase 4: Native Mobile Fork (Only If Browser OS DSP Proves Unworkable)

* **Architectural Reality:** Streaming raw $48\text{ kHz}$ PCM over a hybrid bridge (such as Capacitor) introduces excessive serialization overhead and latency. Going native is a true **native DSP fork**, not a thin mic-plugin wrapper.

* Only if Phase 1a–2 `debugCapture` evidence shows unavoidable mobile-browser OS speech processing breaking core usability on target phones, port pitch estimation natively to Swift (`AVAudioSession.Mode.measurement` + `AVAudioEngine`) and Kotlin/C++ (`AudioSource.UNPROCESSED` with fallback to `VOICE_RECOGNITION`), sharing the DSP specification (or a shared C++/Rust core) and bridging lightweight $\sim 30\text{--}60\text{ Hz}$ telemetry frames to the UI.