# Compare Juiced 2 CPU backends from clean browser profiles

## Setup

Started separate Chrome profiles for Wasm and the JavaScript dynarec. Imported only the 34,834,269-byte checkpoint from slot 4 of the European Juiced 2 release. Before import neither profile had that slot or a Wasm resume profile. The Wasm compiler opened its empty artifact database during boot. Both configurations booted the same game normally, then restored the checkpoint at 4× with WebGPU and xBRZ.

The measurements start at restore and span 160 guest vblanks. This tests a first restore with empty persisted caches. The launch still executes the game's normal boot code before reaching the savestate entry point.

## Measurements

| Backend | Second vblank interval with empty storage | Longest interval on first restore | First restore window | Repeat window in the same worker |
| --- | ---: | ---: | ---: | ---: |
| Explicit Wasm | 396 ms | 4,542 ms | 9,639 ms | 2,834 ms |
| JavaScript dynarec | 869 ms | 4,376 ms | 9,803 ms | 3,021 ms |

Both backends presented 159 frames. The first restore in Wasm interpreted 944,335 guest instructions in the second interval and generated zero JavaScript regions. The JavaScript configuration had generated 4,528 regions by the end of that replay. The large third-interval pause appeared in both clean profiles. These measurements do not identify its cause. The endpoint images varied across builds and timings, so the two first restores are timing evidence. Neither backend reported errors or dialogs.

Reopening the emulator worker after this sequence took 3,417 ms with Wasm and 4,027 ms with the JavaScript configuration. Wasm had learned the slot's resume profile but still recorded 164 artifact misses on this worker. The second interval was 318 ms with Wasm and 876 ms with JavaScript. The browser comparison covers one route and leaves the default backend unchanged.

A later Wasm worker in the same profile recorded 163 artifact hits and one miss. Its second interval was 147 ms. The full window took 4,974 ms, with 5,076 ms on the following repeat in the same worker. These slower windows do not establish an overall loading improvement on this launch. Both presented 159 frames and reproduced the final Wasm image from the empty-cache run.

The resume profile records guest entry addresses and instruction words after restoring the slot. The separate artifact cache stores emitted Wasm batches for a matching build and compiler configuration. On a hit the browser still compiles those Wasm bytes, and the emulator verifies the live guest words before installing the module. Neither optimization is required to restore the saved game. [Artifact implementation and earlier matched trial](2026-12-29-persistent-wasm-resume-artifacts.md)

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
