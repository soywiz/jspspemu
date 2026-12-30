# Reduce Wasm module creation for dense compiler requests

## Investigation

Replayed 120 guest vblanks after restoring the same MediEvil Crypt checkpoint in two fresh WebKit processes. Wasm interpreted 771,000–804,000 instructions before the first vblank while the compiler supplied code. At least 99% of the sampled fallback instructions over the replay began at entries with pending compilations. The first interval lasted 247–265 ms. The graphics worker started its first draw transfer in the last 20 ms of that interval. One JavaScript dynarec control took 945 ms for the first interval on the same route. Its following replay reached the same 58.3 FPS as warm Wasm.

Reusing the compiled cycle check in the interpreter, memoizing small immediates, and linking the worker's byte arrays in place gave no repeatable improvement to the first-vblank time. The combined experiment that also shared local-opcode arrays exposed mutation of those arrays in the emitter. That build lost the compiler worker and fell back to local Wasm compilation. A queue of 12 regions did reduce interpreted work on the first frame, compared with the current 24-region queue. With 12, 24 and 48 regions the measured replay rates overlapped, and all three showed substantial variance between launches.

## Change

Allow the region compiler to group up to 256 entries in a module, up from 128. Keep the 24-region request size and split immediately when two addresses use the same table slot. The existing installation path still checks each entry's pending reservation. A regression compiles 288 entries as two modules, installs them through the resume path and executes every entry. The old compiler produced three modules for the same request.

## Verification

Used the same 140-vblank routes in paired, headless WebGPU launches with the dedicated Wasm worker, 4× rendering and post-processing off. MediEvil used native textures and DPR 2. Juiced 2 used xBRZ and DPR 1. Counts are completed WebAssembly compilations submitted within the replay; concurrent promise times can overlap.

| Replay | Modules, before / after | Longest vblank interval, before / after | FPS, before / after |
| --- | ---: | ---: | ---: |
| MediEvil, WebKit | 301–302 / 237–239 | 211–230 / 215–216 ms | 53.07–53.10 / 53.53–53.63 |
| Juiced 2, WebKit | 240–241 / 195–196 | 192–194 / 189–198 ms | 29.58–29.61 / 29.55–29.63 |
| Juiced 2, Chromium | 248 / 201 | 228 / 217 ms | 30.88 / 31.56 |

All three comparisons reduced module compilations by roughly one fifth. The WebKit frame times overlap. Continuous 60 FPS and installed Safari performance remain open.

The production bundle kept the dedicated compiler active and reported zero JavaScript recompilations and zero Wasm failures in both titles. Its Juiced 2 capture matched the control pixel for pixel. The Crypt capture differed from the controls in roughly the same fraction of pixels as the controls differed from each other, about 0.03% of the compared game region. The build, 1,670 unit cases, 14 server checks, and six PSP cases each with Wasm and the interpreter passed. The focused regression failed before changing the limit, with module sizes of 128, 128 and 32.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
