# Profile the first frame after restoring Infected's park

## Investigation

Restored the park checkpoint in slot 3 of the European release (`ULES00338`) in an isolated Chromium process at 4×. The Wasm compiler worker stayed enabled and generated zero JavaScript regions. The first turn began from the same emulated vblank in each replay.

- A fresh replay presented 300 images in 5.32 seconds. The first interval took 307 ms, including 279 ms in guest thread slices, 32 ms inside Wasm execution and 40 ms preparing guest regions. An immediate reload in the same process presented 300 images in 5.01 seconds with a longest interval of 20 ms.
- A second probe timed the live interpreter during an otherwise identical fresh launch. Its first interval took 249 ms, including 132 ms interpreting pending regions. Reducing the compiler batch to eight regions increased that interval to 269 ms. Shortening host slices for pending work gave 243 ms, and combining both changes gave 255 ms. These trials did not establish a worthwhile improvement.
- Forcing eager native Wasm compilation reduced time inside Wasm in the first interval from 32 to 7 ms, while the interval still took 308 ms. An ordinary new process after a prior replay had persisted its demand profile completed the first interval in 84 ms. A smaller profile seeded experimentally with entry addresses observed in a warm replay took 190 ms. Wasm can link multiple guest entries during one dispatcher call, so that seed covered only part of the executed code.
- The street checkpoint presented 1,033 images over 1,400 guest vblanks across the following sequence. Its first interval took 238 ms, of which 220 ms was spent in guest thread slices. A later 112 ms interval contained only 9 ms of guest thread work and needs separate investigation.

The instrumentation stayed outside the shipped build. The initial QA profile contained only the opening street slot. The campaign profile supplied both tested checkpoints. The first cold park interval still needs a fix for the uncached interpreter path, and the game remains in `ingame`.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
