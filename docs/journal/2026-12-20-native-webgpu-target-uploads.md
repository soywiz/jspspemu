# Expand full VRAM uploads on the GPU at higher render scales

## Evidence

With Cars Race-O-Rama stopped on the grid, a 1.6 second sample spent 168 ms rebuilding the 256-wide RGBA8888 scratch surface on the host and 161 ms expanding the 512-wide RGBA5551 display target. These pages had to be restored from RAM. An existing optimization for resident snapshots could not supply them. The CPU produced a scaled color image plus a separate full-size stencil image for every such upload.

## Change

`src/core/gpu/webgpu/framebuffer.ts` now sends the tightly packed guest bytes to the existing restore compute shader. The shader expands color and stencil together at the selected scale. The full reload runs after the resident and pitched patch paths. Native scale, disabled lazy readback, padded targets, missing stencil and oversized inputs keep their original handling.

## Verification and risks

- A real WebGPU test initially recorded 2,785,280 upload bytes for a 512×272 RGB5551 surface at 2×. It now records 278,528. The test checks the first expanded rows, a pitched edit, and the final color and stencil of a narrow 8888 target. A swap test counted the old texture uploads, so it now checks the native byte total, stencil copies, and fallback reload after a CPU write.
- Build, 461 unit tests, both player/server checks, 52 Deno WebGPU cases and 15 PSP graphics cases passed.
- From the same 4× slot 2 on Chrome the previous run completed 44 screen blits in 5.13 s. The new build completed 52 in 5.12 s. A separate prototype run reached 61 in 5.12 s, so timings vary. A 310×280 area around the car was byte-identical.
- Readbacks for the game's reduction effect remain expensive. GPU restore uses the existing scratch buffers and must be submitted before their next reuse. The headless mapped path is unchanged.

## Screenshots

Cars Race-O-Rama at 4× in Chrome, stopped on the same straight with slightly different race times.

![Before, Cars Race-O-Rama at the start of lap one](./images/2026-12-20-native-webgpu-target-uploads/before.png)

![After, Cars Race-O-Rama at the start of lap one](./images/2026-12-20-native-webgpu-target-uploads/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
