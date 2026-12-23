# Projected framebuffer feedback bounds

## Change

The translucent meshes in Power Stone Collection still required hundreds of destination reads per frame after opaque draws stopped copying the framebuffer. Each remaining triangle copied the complete scissor even when its visible area was small.

At scaled resolutions, the Fast path now intersects the scissor with a conservative projected bound when it can establish that the triangle stays in front of the eye. The bound includes a two-native-pixel margin for coordinate rounding and bias. Draws with ill-conditioned projections, unsupported geometry or translated framebuffer regions keep the original scissor. The fragment program and the order of destination reads, tests and writes stay the same.

## Verification

- The new WebGPU regression failed with a full-width copy before the change. It now verifies the smaller region and compares the output with the precise path across the sampled frame rectangle.
- Production build, 660 unit cases, 12 player and serving checks, 56 WebGPU edge checks and 44 PSP GPU integration cases passed.
- Replayed slot 5 at 4× with the new bounds disabled and enabled on the same Chrome build. The opening fight averaged 9.8 and 11.1 presented FPS respectively. Following samples recorded about 1.65 billion and 5.58 million copied pixels per presented frame. The remaining per-triangle copies and pass switches still limit speed. The game remains classified as slow with visual artifacts.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
