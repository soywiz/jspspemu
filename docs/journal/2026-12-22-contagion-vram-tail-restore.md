# Restore full RGBA rows ending exactly at the VRAM boundary

## Problem

The last full canvas download per frame in Coded Arms Contagion came from selecting a 512-wide target at 0x04198000. Only 208 rows fit. The first 136 overlap a pending 272-row GPU image, while the rest are available in guest memory. Rejecting every truncated RGBA surface forced the entire old image through a synchronous canvas read.

## Change

Allow [Framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) to reuse its existing snapshot and gap restore path for tightly pitched RGBA targets whose last complete row ends exactly at the end of eDRAM. The extent calculation already limits the row count. Keep the existing fallback when the boundary cuts a row. A smaller scissor alone would give an unsafe bound for later draws to the same target.

## Verification and limits

- A new WebGPU regression rejected the unexpected download on the prior build. At 2× it verifies the first and last GPU pixels and both ends of the RAM tail. The build, 590 unit tests, 11 server checks and 76 WebGPU checks passed.
- In Chrome at 4× with JS dynarec and both workers, restored slot 3 in the tutorial. The first 3.853 seconds yielded 110 frames. Movement to the first radio conversation yielded 182 frames in 6.304 seconds. After advancing the conversation and continuing toward the exit, 158 frames in 5.351 seconds gave 29.5 FPS and 320 vblanks. Each presentation required just the 1 × 2 color probe. The previous 512 × 544 reads were gone. All 251 audio callbacks in the last run contained signal.
- The in-game profile save, opening movies, tutorial controls and save-state restore were exercised. Later missions, multiplayer and complete audio fidelity remain unverified.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
