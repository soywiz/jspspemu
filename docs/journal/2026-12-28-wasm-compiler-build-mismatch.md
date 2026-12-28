# Recover Wasm execution after a compiler worker build mismatch

## Problem

An instrumented Resistance: Retribution run paired a CPU worker from before the native VFPU random instructions with a newer compiler worker. The newer modules imported a helper that the CPU worker did not expose. The first link error disabled the entire block cache for the session, so guest execution stayed on the interpreter. This was the cause of the one-FPS run discarded during the depth readback tests. [Depth readback investigation](./2026-12-28-resistance-packed-depth-readback.md)

## Change

The CPU and compiler workers now include the existing embedded player build identity in the request and response. Either side can reject a mismatch before a module reaches the live function table. A rejected request uses the existing local Wasm compiler. This also covers a worker built before it reported its identity.

If a returned module still fails to link, the CPU drops the remote compiler and recompiles the remaining entries locally. Entries already installed keep their table slots. In-flight batches discard worker replies after another batch finds a failure, and the same reservation checks still reject guest code overwritten during compilation.

## Verification

- Both new regressions fail on the old code. One sends a mismatched or unversioned reply with two requests pending and verifies that the worker is terminated. The other installs one valid module before the invalid one, then checks the installed entry, the retried entry, a concurrently compiled entry and a new region. All execute in Wasm with zero JavaScript regions.
- In Chrome at 4× with xBRZ textures, restored the Rotterdam savestate in each variant. With the original mixed bundles the emulator installed zero Wasm entries and presented six frames in 4.21 s (1.4 FPS). With the old CPU worker and the fixed compiler, the game presented 112 frames in 4.23 s. With the fixed CPU worker and the old compiler, it presented 117 in 4.23 s. Injecting a missing helper into a worker with the same build identity also recovered, presenting 117 in 4.22 s. Each recovered run installed more than 54,000 Wasm entries locally and generated zero JavaScript regions. The matching workers kept compiling remotely and presented 117 frames in 4.06 s. These are cold-restore runs, including compilation.
- The production build, 1,164 unit tests, 12 serving tests and 11 selected PSP fixtures passed. The fixtures passed with both Wasm and the interpreter. On a freshly started development server, the Sprite Sample rendered with the emulator, GE and compiler workers active. The older profiling server was still serving its original CPU build metadata alongside a compiler bundle from a later build. Its worker was correctly rejected.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
