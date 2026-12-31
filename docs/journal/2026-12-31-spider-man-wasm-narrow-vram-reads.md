# Keep clean byte and halfword VRAM loads in Wasm

## Problem

Reopened the European Spider-Man 3 release (ULES00938) in headless WebKit, passed the empty save dialog and captured the opening fight at guest vblank 12,938. On a 240-vblank repeat at 4×, the Wasm host bus counted 251,753 signed and unsigned byte and halfword reads in the first physical VRAM bank. The existing Wasm dispatcher already handled clean word loads in that bank. The narrower operations still entered JavaScript.

## Change

Reuse the live GE page check in the dispatcher for all scalar load widths. Keep the original byte offset through the check, then apply the PSP alignment and sign extension of the selected instruction. The bus still handles other banks, pages pending a GE write, and configurations without coherent page flags. The module that dispatches the compiled blocks changes. The individual compiled blocks still use their existing load import.

The first version of the regression assumed that the chosen mirror returned the same byte as the physical bank. The memory implementation's mirror read supplied the comparison value instead. The regression then failed on the four extra host bus calls on the previous build. It passes with the change, covering signed and unsigned narrow loads, odd halfword addresses, an uncached alias, the mirrored bank and new GE ownership before a branch delay-slot load.

## Measurements

Headless WebKit and Chromium rendered the checkpoint at 4× with WebGPU, xBRZ, and separate GE and Wasm compiler workers. The same 240-vblank input sequence was replayed after each restore. The comparison below uses runs with 238 presentations. One cold and one repeat WebKit candidate produced fewer images. Final captures could also vary between repeats of the unchanged build. One warm comparison on each browser matched its control exactly.

| Browser | First FPS, control / change | Repeat FPS, control / change |
| --- | ---: | ---: |
| WebKit | 46.24 / 46.00 | 49.27–49.33 / 49.05–50.53 |
| Chromium | 55.53 / 55.24 | 59.47 / 59.46–59.48 |

A separate candidate profile recorded zero narrow host loads over a matching 238-presentation window. A WebKit worker benchmark with 1.54 million narrow loads per sample returned the same results and overlapping times around 22 ms. A word-load comparison ran around 11 ms on both builds. A first benchmark attempt served a worker without actual shared memory on a synthetic origin. A local HTTP server with cross-origin isolation fixed the worker environment. The browser replays recorded zero JavaScript dynarec compilations and zero Wasm compilation failures.

The current scene remains below full speed at 4× on WebKit. At 1× in turbo the warmed control reached 51.95 FPS, compared with 48.85 FPS in its 4× turbo run. A separate host trace measured about 1.17 seconds in CPU GE commands in the WebKit warm sample versus 0.72 seconds in Chromium. The timings include work the GE was already doing before it received each command. Removing the narrower memory bus calls does not resolve that difference. Installed Safari and later gameplay remain unverified.

## Verification

The web build and all 1,815 unit tests and 15 server tests passed. The focused Wasm unit suite passed all 187 cases. Eight PSP integration cases passed in both Wasm and the interpreter. They cover narrow and word load/store, LL/SC, cache operations, instruction cache, eDRAM, transfer mirrors and render-target copy. The preceding revision passed all 840 cases in the full Wasm run. Its full interpreter run was still in progress.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Exact model Unavailable (not exposed by runtime)
