# Reuse Wasm compilation artifacts across player builds

## Problem

Restoring a save state uses previously compiled Wasm regions from IndexedDB where available. The cache key included the player revision and build timestamp. Changes to the launcher could therefore make the compiler regenerate the same regions the next time a game was restored.

## Change

The web build fingerprints the generated compiler worker and its bundled dependencies with the player build metadata omitted. The compiler worker uses that fingerprint to select its persisted artifacts. The worker handshake still uses the full player build identity. The cache still validates the compiler settings, entry points and guest instruction words before using a batch. Updating to the new key starts a fresh artifact namespace.

## Verification

Replayed Driver 76 from slot 4 at 4× on headless Chrome with the Apple WebGPU adapter. A different player build using the same compiler reused all 192 requested batches after seeding the cache. The control builds that keyed the artifacts to the player release missed all 192. An interleaved trial also missed after several builds had written to the same 512-entry cache. The final comparison started each browser on a separate copy of the same seeded profile to control for cache eviction. One control launch timed out waiting for the page load event. Waiting for the DOM and then for the game controls allowed the retry to complete.

| Cache key | Batch hits | Sum of optional request durations | Longest of the first 60 vblank intervals | Wall time for the next 120 vblanks |
| --- | ---: | ---: | ---: | ---: |
| Player build | 0/192 | 23.07 s | 201 ms | 1.998 s |
| Compiler fingerprint | 192/192 | 7.16 s | 161 ms | 2.030 s |

The optional requests overlap. Both runs linked 242 modules, presented 120 frames in the measured window, and executed zero JavaScript dynarec regions. The first 60 intervals still included noticeable stalls, and the peak varied from 155 to 219 ms in earlier controls. The measurements establish reuse and lower cumulative request time. The effect on visible stalls remains inconclusive.

`npm run unit_test` passed 1,418 unit tests and 14 player build tests. The bundling regressions verify that a release identity change preserves the compiler fingerprint and that an imported compiler dependency change invalidates it on rebuild. The isolated development server test verifies that it serves the fingerprint in the compiler worker. Three targeted Wasm integration tests passed for `cpu/lsu/cacheop`, `cpu/vfpu/prefix_branch` and `gpu/primitives/lines`.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
