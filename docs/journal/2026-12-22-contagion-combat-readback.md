# Prefetch recurrent framebuffer probes during Coded Arms Contagion combat

## Problem

The mission 0 firefight fell to 19–21 FPS at 4×. The CPU often reads the pixel at (238, 134) from the previous buffer. The synchronous draw and canvas read for a single RGBA word still blocked the CPU for 6–15 ms in sampled frames. A moving target introduced other probes in the same snapshot, forcing full 512 × 544 downloads. The GPU had finished each of 95 sampled center pixels before the CPU requested it.

## Investigation and change

A trial returning immediately for completed list waits raised the presentation count but advanced the guest just 4.31 seconds in 9.03 wall seconds. Discarded it. A first read-ahead trial with two narrow bands missed moving checks as the action shifted across several rows.

[ColorProbeCache](../../src/core/gpu/webgpu/readback.ts) learns a short range of recent probe rows per RGBA surface. It encodes a copy after the normal packing pass and starts mapping after submission. A lookup can only see the immutable data of its own submission, including the stencil byte. Missing or late data uses the existing synchronous path. At most two staging buffers of 96 rows each are allocated per sampled surface. Prediction expires after four submissions without a new sample. The pending VRAM write allows several cached hits and at most one synchronous probe, with a 16-range fragmentation limit. An overlapping newer CPU write still forces reconciliation.

## Verification and limits

- A new WebGPU regression initially took the synchronous path on every frame. It checks changing RGB and stencil, an extra moving probe and a read before mapping completes. Another test checks that the fallback preserves all 16 newer CPU words. Build, 606 unit tests, 11 server checks and 77 WebGPU tests passed.
- Compared ten seconds holding fire from the same combat checkpoint in Chrome with JS dynarec, both workers, 1920 × 1088 and normal speed. Disabling only the predictive copies gave 244 presentations and 261 blocking canvas reads, including 16 full downloads. Enabling them gave 294 presentations and three small reads. Both runs advanced 600 PSP VBlanks. The slowest one-second interval improved from 19 to 27 presentations.
- A repeat with audio instrumentation produced 202 presentations in 6.902 seconds with 323 non-silent callbacks out of 323. Two full downloads still occurred. The integration suite was running concurrently during the measurements. The original classification stays at ingame because there are still brief drops and other missions remain unchecked. No rendering change was intended.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
