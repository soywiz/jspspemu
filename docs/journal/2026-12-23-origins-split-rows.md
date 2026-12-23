# Compose surviving color pixels beside translated depth

## Problem

The first blur pass inside the burning house requested 171 rows of RGBA8888 at `0x04170000`. At row 160, depth at `0x041C0000` owned the first 1,024 bytes out of 2,048 and color still owned the second half. The [bounded blur](2026-12-23-origins-blur-rows.md) kept the single probe small, but gathering the eleven split rows pulled both planes to RAM and forced the next probe down the bulk path.

## Change

The [framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) includes the surviving parts of an aligned, same-format color source in the existing split-row assembly. The matching pass already supplies complete rows. Only the leading or trailing fragments of overwritten spans need to be considered here. The renderer still resolves a partial row through memory when an owner is missing.

## Verification

- The [regression](../../test/gpuTest.ts) failed with one whole-snapshot read before capture. The updated path takes none. Materializing all 171 rows produces the same bytes as resolving guest VRAM. All 623 unit cases, 11 server checks, 82 standalone WebGPU cases, 15 targeted PSP GPU autotests and the build passed.
- In Silent Hill Origins ULES00869 on the same slot 4, Chrome with JS dynarec, both workers and 4× reached 288 frames in 4.805 seconds with 4.805 seconds of guest time. The previous run gave 172 frames. There were no full 512 × 544 downloads in 114 presentations. The remaining 480 × 272 download comes from the two guard rows of a different display copy.
- Traversed the lobby, staircase cutscene and upstairs door. Saved slot 5 by the fire on the upper floor and restored it from a fresh page. The earlier DataView error did not reproduce. At the second position, 376 frames took 7.008 seconds (53.7 FPS, 89.5% speed), with lower one-second samples. The lobby figure does not establish full speed throughout the house.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
