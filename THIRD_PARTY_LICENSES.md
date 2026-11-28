# Third-Party Licenses

## Bundled runtime code

| Package | Version | License | Used for |
| ------- | ------- | ------- | -------- |
| [pitchy](https://github.com/ianprime0509/pitchy) | 4.1.0 | MIT (© 2018–2021 Ian Johnson) | FFT autocorrelation (`Autocorrelator`) for the McLeod Pitch Method, bundled into the AudioWorklet |
| [fft.js](https://github.com/indutny/fft.js) | 4.0.4 | MIT (© Fedor Indutny) | Radix-4 FFT used by pitchy |
| [React](https://react.dev) / React DOM | 19.x | MIT (© Meta Platforms, Inc. and affiliates) | UI |

> Note: the architecture plan listed pitchy as 0BSD. The published 4.1.0 package
> and its `LICENSE` file are **MIT**, which is equally compatible with this
> project's MIT license.

## Audio samples

None vendored yet. Piano samples (Phase 1a) must have their license verified
and recorded here **before** they are committed to `public/samples/`.

## Test fixtures

None yet. Planned: a curated subset of the Vocadito solo-singing dataset
(CC BY 4.0; verify the license and record the attribution here when vendoring) plus CC0 clips donated via the Debug
Capture page (`"license": "CC0-1.0"` in the clip's JSON metadata).
