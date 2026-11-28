# Third-Party Licenses

## Bundled runtime code

| Package | Version | License | Used for |
| ------- | ------- | ------- | -------- |
| [pitchy](https://github.com/ianprime0509/pitchy) | 4.1.0 | MIT (© 2018–2021 Ian Johnson) | FFT autocorrelation (`Autocorrelator`) for the McLeod Pitch Method, bundled into the AudioWorklet |
| [fft.js](https://github.com/indutny/fft.js) | 4.0.4 | MIT (© Fedor Indutny) | Radix-4 FFT used by pitchy |
| [React](https://react.dev) / React DOM | 19.x | MIT (© Meta Platforms, Inc. and affiliates) | UI |
| [smplr](https://github.com/danigb/smplr) | 1.2.1 | MIT (© danigb) | Piano sample playback |
| [tonal](https://github.com/tonaljs/tonal) | 6.x | MIT (© danigb) | Interval names / music theory |

> Note: the architecture plan listed pitchy as 0BSD. The published 4.1.0 package
> and its `LICENSE` file are **MIT**, which is equally compatible with this
> project's MIT license.

## Audio samples

### `public/samples/piano/*.mp3` — Salamander Grand Piano V3

- **Author:** Alexander Holm (recording of a Yamaha C5); V3 retuned by Markus Fiedler
- **License:** [Creative Commons Attribution 3.0 (CC BY 3.0)](https://creativecommons.org/licenses/by/3.0/)
- **Source:** Tone.js audio collection, https://github.com/Tonejs/audio/tree/master/salamander
  (files served from `https://tonejs.github.io/audio/salamander/`)
- **Changes made:** 13 notes (C3, D♯3, F♯3, A3, C4, D♯4, F♯4, A4, C5, D♯5, F♯5, A5, C6)
  trimmed to the first ~2.5 s at MP3 frame boundaries with `scripts/trim-mp3.mjs`
  (no re-encoding); ID3 tags removed. Total size ≈ 225 KB.

## Test fixtures

### Vocadito (downloaded on demand, not committed)

`npm run fetch:vocadito` downloads the dataset from Zenodo, verifies its MD5 and extracts the audio, f0 and note
annotations into `tests/fixtures/vocadito/` (git-ignored). It is used only by
`tests/realVoiceRegression.test.ts` and is never shipped in the app.

- **Title:** vocadito: A dataset of solo vocals with f0, note, and lyric Annotations
- **Authors:** Rachel Bittner, Katherine Pasalo, Juan José Bosch, Gabriel Meseguer Brocal, David Rubinstein (2021)
- **License:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)
- **Source:** Zenodo, https://doi.org/10.5281/zenodo.5578807 (`vocadito.zip`, MD5 `dea40fd18f14d899643c4ba221b33a46`)
- **Paper:** arXiv:2110.05580
- **Changes made:** none; macOS resource-fork files and the lyrics are not extracted.

```bibtex
@dataset{bittner_2021_5578807,
  author    = {Bittner, Rachel and Pasalo, Katherine and Bosch, Juan José and Meseguer Brocal, Gabriel and Rubinstein, David},
  title     = {vocadito: A dataset of solo vocals with f0, note, and lyric Annotations},
  month     = oct,
  year      = 2021,
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.5578807},
  url       = {https://doi.org/10.5281/zenodo.5578807}
}
```

### Debug Capture donations

None yet. CC0 clips donated via the Debug Capture page (`"license": "CC0-1.0"` in the clip's JSON metadata) will be
added to `tests/fixtures/vocals/`.
