# Read an aligned RGBA word without downloading both framebuffer planes

## Problem

The CPU in Coded Arms Contagion reads one 32-bit pixel near the middle of the display on every frame. A one-byte request already supported a small probe. A full pixel forced a 512 × 544 canvas read for RGB and stencil.

## Change

The WebGPU snapshot can return one RGB pixel and its stencil byte in a single 1 × 2 read. The guest owns the resulting four bytes until the next GPU write. Restrict the optimization to an aligned word held entirely by one snapshot. Fall back to the existing merge if a newer store intersects any channel. Further probes on the same pending write use the normal download to bound synchronization and fragmentation.

## Verification and limits

- The original code took the bulk path in the new word case, returning the test pattern for the whole surface. The regression checks channel order, stencil and a later write. A second test verifies that a word with a newer CPU byte bypasses the probe.
- Build, 590 unit tests, 11 server checks and 75 WebGPU checks passed.
- In the same tutorial position at 4×, 135 frames produced 135 reads at 1 × 2 and 135 at 512 × 544. Previously both reads were full sized. This reduces data transfer but still waits on the GPU. The remaining large read restores a different render target. Frame rate in this sample was 27.8 FPS with the broader integration suite running.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
