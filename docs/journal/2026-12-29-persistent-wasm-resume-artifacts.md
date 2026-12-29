# Persist emitted Wasm for save-state resumes

## Problem

Restoring the first HIN race in Juiced 2 queued 3,180 previously visited regions for compilation. The compiler worker still decoded and emitted those regions on each visit. During the second vblank interval, the emulator interpreted hundreds of thousands of instructions while waiting for Wasm modules to arrive.

## Change

Keep the emitted bytes for optional resume batches in IndexedDB. A fresh worker loads the keys in the background. Known misses go straight to the emitter. On a hit, the worker verifies the exact guest words and entry addresses and compiles the cached bytes. The cache key includes the build and compiler settings. Cancelled jobs still discard their results, and the CPU rechecks guest RAM before linking a module.

Writes run after 750 ms without a new batch. Pending data is limited to 8 MiB. Each persisted batch is limited to 128 KiB and the oldest writes are evicted above 512 batches. Storage and compilation failures fall back to ordinary emission. Save states remain portable across CPU backends.

The first prototype performed a storage transaction for each request and wrote before replying. Its empty-cache run spent 270 ms in the second vblank interval, compared with 216–229 ms in two controls. The deferred writes and initial key lookup brought the empty-cache run back into the control range.

## Verification

Chrome restored the same Juiced 2 slot at 4× with WebGPU and xBRZ textures. Each run used a fresh emulator instance and presented 89 frames over 90 vblanks. The runs compiled zero JavaScript regions and had no page errors or error dialogs.

| Wasm resume | Second vblank interval | Interpreted instructions in that interval | First 90 vblanks after resume |
| --- | ---: | ---: | ---: |
| Control, two runs | 213.7–222.7 ms | 365,503–419,525 | 1,906–1,927 ms |
| Empty cache | 220.9 ms | 409,598 | 1,915 ms |
| Populated cache, two runs | 109.6–112.5 ms | 609 | 1,760–1,761 ms |

The worker reported 142 cache hits on each populated run. A separate Chromium check verified persistence across cache instances, eviction above 512 records, rejection of oversized batches, isolation by build and compiler settings, and rejection of mismatched guest words. The new unit regression failed when the emitter did not expose bytes and passed after recompiling and linking the captured bytes through the resume path. The web build, 1,298 unit tests, 12 serving tests and six focused PSP fixtures each with Wasm and the interpreter passed.

The cache helps repeat resumes on the same build. The second interval still exceeds the frame budget and Juiced 2 remains in the slow category. Browsers can evict the cache or terminate a worker before its pending writes run, so repeat loads must continue to work after a miss.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
