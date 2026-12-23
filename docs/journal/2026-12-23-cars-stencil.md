# Retain the scaled race scene across stencil-only updates

## Problem

After [preserving the final copy](2026-12-23-cars-grid.md), the speedometer was sharper but the car and road remained pixelated. In five consecutive Race-O-Rama frames the GE worker rewrote a 480 × 272 rectangle at a pitch of 512 RGBA pixels. Around 112,000 alpha bytes changed. Every RGB byte across the full pitch matched the last downloaded scene. Restoring those rows from VRAM still replaced each group of 4 × 4 host samples with one color.

## Change

Check the last downloaded snapshot against all native RGB bytes before restoring a wide patch at the origin of a valid scaled surface. The [restore shader](../../src/core/gpu/webgpu/framebuffer.ts) expands only the new stencil when they match. Destination-alpha blending already seeds alpha from the stencil aspect. The [comparison](../../src/core/gpu/webgpu/readback.ts) does not request another download. Incomplete rows in the snapshot, overwritten ranges, other pending writers, a target switch or any changed RGB byte keep the normal restore path.

## Verification

- The [new test](../../test/gpuRestoreTest.ts) read green instead of blue from the first host sample before the fix. It now checks two distinct samples, expanded stencil, untouched padding and a one-bit RGB difference that must force the normal upload.
- Build, 86 WebGPU tests, 627 unit tests, 11 server checks and 15 PSP graphics cases passed. Chrome confirmed the stencil-only dispatch on the live GE worker. The 5.5 second acceleration replay reached 131 presentations in 6.029 seconds (21.7 FPS, 262 vblanks), close to the previous 21.5 FPS. The synchronous downloads still limit speed.

## Screenshots

Slot 2, same stationary start, no input, 4× and 0.36 s on the clock. The control capture disabled the new shader condition in the served worker. Compare the roof number, the white edge of the road and the stands. The native fog mask still has PSP resolution.

![Full native upload flattens the car and track](images/2026-12-23-cars-stencil/before.png)

![Stencil-only upload preserves the scaled car and track](images/2026-12-23-cars-stencil/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
