# Respond earlier to sustained graphics slowdowns

## Problem

In Chrome, the automatic mode spent about six seconds at 4× in the first deck fight of Logan's Shadow before selecting 2×. The fixed 2× replay reached 57.25 presented FPS over the same 600 guest VBlanks. The automatic control on `bf05b414` delivered 52.63–52.82 FPS.

## Change

Sample graphics performance every 500 ms independently of the FPS badge. Downshift after three slow readings in the last four samples, or earlier when two consecutive samples lose more frames than an isolated 250 ms interruption would at full guest speed. The monitor continues to measure guest VBlanks and missed framebuffer flips separately. It clears the sample history during paused, hidden, dialog and fast-forward states. The quality ladder still starts at 4× with FSR and FXAA and removes active FSR before reducing resolution.

A prototype with earlier settling and the old one-second cadence reached 53.47–53.57 FPS in the deck fight. Half-second samples with the sustained rule reached 54.94–55.00 FPS. A slower cadence delayed the useful downshift, even when it recognized the same slowdown.

## Verification

Replayed 600 guest VBlanks with identical inputs in fresh Chrome contexts using WebGPU, xBRZ, dedicated Wasm and split CPU and GE workers. The packaged build reached **55.51 FPS in both runs** and switched from 4× to 2× about two seconds after the observation began. Each run presented 598 frames. The largest VBlank interval was 214.25 ms. A roughly 100 ms delay near replay VBlank 234 remains. Fixed 4× performance is unaffected by this change.

WipEout Pulse presented 59.23 FPS over 660 Moa Therma White VBlanks and held 4×. FlatOut averaged 55.13 guest VBlanks/s on the control and 55.15 with the change, at roughly 27.4 presented FPS in both cases. FlatOut presents every other guest VBlank. On this route the new monitor reached 2× after 2.5 seconds and later selected 1×. The control selected 2× after ten seconds. These timings describe one route. All game replays reported zero JavaScript dynarec compilations and zero Wasm failures.

The half-second response expectations failed against the earlier model. The isolated 250 ms interruption, the nominal 30 FPS cadence, missed flips, pause and counter resets are covered by the focused suite. Chrome with the cube demo and a simulated sustained deficit confirmed 4× FSR + FXAA → 4× FXAA → 2× → 1× on a 1,306-pixel-high output and restored the prior manual filter preferences when switching back. The initial prototype build used an array method unavailable in the TypeScript target. Indexing the existing array directly resolved the type-check failure.

The production build, all 1,836 unit cases and 15 server checks passed.

## Execution metadata

- Date 2027-01-02
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
