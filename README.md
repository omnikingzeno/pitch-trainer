# Pitch Trainer

A free, open-source web app for training your ear and your voice, with a built-in instrument tuner. Everything runs in
your browser: there are no accounts and no uploads.

**[Try it now](https://omnikingzeno.github.io/pitch-trainer/)** on your phone or computer.

## Features

### Ear Training

Listen to a real piano and name what you hear.

- **Intervals:** minor second to octave, played ascending, descending, together or mixed.
- **Note in Key:** hear a key, then name the scale degree of the next note. Works in every major and natural minor key.
- **Chords:** major, minor, diminished, augmented and five kinds of seventh chord, as blocks or arpeggios, with
  optional inversions.

Answer by clicking, with the keyboard, or by playing the notes on a MIDI keyboard (in browsers that support Web MIDI).

### Hold the Note

Sing a target note, anywhere from E1 to C7, and keep it steady. A live meter shows whether you are flat, sharp or in
tune, a timer counts how long you hold it, and a graph shows your last 5 seconds of pitch. Choose a tolerance of ±30,
±20 or ±10 cents. Natural vibrato doesn't count against you unless you turn on strict mode.

### Tuner

Play a string and the tuner shows the nearest note and how far off you are. Use it for any instrument in chromatic
mode, or pick guitar, bass guitar, ukulele, violin, viola or cello to tune to its open strings.

### Vocal Range

Find the lowest and highest notes you can sing. Step down, then up, holding each note for about a second, and see your
range fill in on a piano keyboard. Your results are kept so you can compare them over time, and Hold the Note picks its
target notes from your own range.

### Sing Along

Pick a song from your device and the app separates the singer from the music, right on your phone or computer.

- **Can you sing it?** The app finds the song's lowest and highest notes and compares them with your vocal range.
- **Change the key:** move the music up or down while it plays, or let the app suggest the key that suits you best.
- **See the melody:** the singer's notes move past as the song plays, in the key you chose. Turn on the microphone and
  your own voice is drawn over them: green on the right note, orange off it. Use
  headphones, so that the microphone hears only you.
- **Practise:** set the music and the original singer to any volume. Songs you add are kept, ready to open again.
- **Download:** save the music, the vocals, or the music in your key as WAV files.

Choose how each song is separated:

| | Quick | Best quality |
| --- | --- | --- |
| Download, once | 39 MB | 126 MB |
| Time for a 4-minute song | under a minute on most computers | about 2 minutes on a laptop with WebGPU, much longer without it or on a phone |
| Sound | some of the singer may stay in the music | cleaner, and drums keep their sound when the key changes |

### Also included

- **Mic check:** a 10-second test of your microphone and room, with advice on fixing any problems.
- **Note names:** Western (C D E), solfège (Do Re Mi) or Indian sargam (Sa Re Ga).
- **Concert pitch:** set A4 anywhere from 430 to 450 Hz.
- **Saved progress:** your accuracy, best holds, vocal ranges and settings are kept on your device.
- **Works offline:** install it like an app and use it without a connection.

## Getting started

You need [Node.js](https://nodejs.org/) 22.12 or newer.

```sh
npm install
npm run dev
```

Then open http://localhost:5173/.

### Try it on your phone

Browsers only allow microphone access over HTTPS (or on `localhost`), so there is a separate command for phones:

```sh
npm run phone
```

With the phone on the same Wi-Fi, open the "Network" address it prints and accept the certificate warning. Offline mode
isn't available this way.

## Development

Built with React, TypeScript and Vite. Pitch detection runs in an AudioWorklet and uses the McLeod Pitch Method, built
on [pitchy](https://github.com/ianprime0509/pitchy). Songs are separated by
[Spleeter](https://github.com/deezer/spleeter) (Quick) or [Demucs](https://github.com/adefossez/demucs) (Best quality),
running on [ONNX Runtime Web](https://onnxruntime.ai/), and their key is changed with
[Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/).

| Command | What it does |
| ------- | ------------ |
| `npm run dev` | Start the development server |
| `npm run build` | Build the static site into `dist/` |
| `npm run preview` | Serve the build locally, including offline support |
| `npm run typecheck` | Check the TypeScript types |
| `npm test` | Run the unit and pitch accuracy tests |
| `npm run test:e2e` | Run the browser tests (first run `npx playwright install chromium webkit`) |
| `npm run fetch:vocadito` | Download the optional [Vocadito](https://doi.org/10.5281/zenodo.5578807) singing dataset (58.5 MB), which adds real-voice accuracy tests |

| Folder | Contents |
| ------ | -------- |
| `src/audio/` | Pitch detection, scoring, playback and music theory |
| `src/modes/` | The app's pages |
| `src/components/` | Shared interface parts, such as the meters |
| `src/state/` | Saved progress, settings and live data |
| `tests/` | Unit tests, with browser tests in `tests/e2e/` |

The build is a static site that any web host can serve. It assumes the path `/pitch-trainer/`; set the `BASE_PATH`
environment variable when building to change it.

## Reporting a pitch detection problem

If the app misreads your voice or instrument, a recording helps to find out why:

1. Open **Debug Capture** from the link at the bottom of any page.
2. Start the microphone and record a 5-second clip: one second of silence, then a steady note.
3. Download the WAV and JSON files and attach both to a GitHub issue, along with your device and browser.

The recording stays on your device unless you share it. Tick **Donate this clip as a CC0 test fixture** if you are happy
for it to be added to the project's public tests.

## License

[MIT](LICENSE). The piano is the Salamander Grand Piano by Alexander Holm, used under CC BY 3.0. See
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for all third-party credits.
