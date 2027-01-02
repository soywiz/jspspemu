# Map MotoGP’s packed framebuffer before a full-page DMA

## Reproduction

Started the European MotoGP release, `UCES00373`, with desktop Chrome, Apple WebGPU, xBRZ, and dedicated CPU, GE, and Wasm compiler workers. Created a profile, chose Arcade at Jerez, and saved a local grid checkpoint at VBlank 4,280. The game copies a 278,528-byte RGBA5551 page from VRAM to system RAM for the LCD. The early replay probe counted only WebGPU presentations and returned zero. Using the player’s combined presentation counter measured the distinct 480 × 272 canvas updates emitted by the game.

The first 4× replay recorded a 962.72 ms interval. A 2× control reached 58.97 FPS. Later fresh 4× contexts did not reproduce the near-second interval. The detailed trace did show recurring synchronous 512 × 544 canvas downloads before the game’s DMA. The first large RGBA5551 request had no mapped readback available.

## Change

Use the existing bulk native mapping path for wide RGBA5551 snapshots in the non-WebKit renderer. The read barrier can await the packed words already produced by the GE. The pending VRAM write continues to merge newer CPU stores, with the original snapshot available if mapping fails.

## Verification

With matching instrumentation over 240 VBlanks at 4×, the control performed 228 synchronous canvas downloads in 870 ms of recorded call time. The trial performed zero canvas downloads and mapped 231 packed snapshots in 398 ms of recorded call time. The timings are for the observed operations and can include overlapping GPU work.

In the 450-VBlank uninstrumented comparison, the two matched controls reached 58.89 FPS with peaks of 92.54–95.94 ms. The two packaged replays reached 58.95–59.01 FPS with peaks of 87.13–91.84 ms. Each completed 448 distinct frames, with zero JavaScript dynarec compilations and zero Wasm failures. All four final captures matched pixel for pixel. The isolated near-second interval did not recur on the controls or the changed renderer.

The new RGBA5551 regression failed on the parent and passes with the fix. It checks all words across an offset 64-row snapshot, preserves an intervening CPU write, and verifies the snapshot release. All 55 framebuffer and depth checks passed, together with the build, 1,842 unit cases, 15 local server checks, and five Wasm PSP fixtures covering DMA, framebuffer copies and 16-bit pixel formats. The sandbox denied loopback listeners in the first server run. Both affected checks passed with loopback access. The endpoint remains the native-resolution RAM scanout used by the game.

## Execution metadata

- Date 2027-01-02 (CET)
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
