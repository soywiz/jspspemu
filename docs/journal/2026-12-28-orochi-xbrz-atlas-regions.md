# Limit xBRZ reconstruction to sampled sprite regions

## Problem

KOF '94 in the European Orochi Saga collection still ran around 13–14 FPS at 4× after the framebuffer readback fix. A trace of clamped through sprites found 2,126 reconstructions of 128×128 atlases and 612 of 512×512 atlases across 51 frames. With a four-texel margin on all sides, the 512×512 draws typically used less than 1% of the original atlas area on average.

## Change

Use the guest UV rectangle from aligned, clamped sprites with valid interpolation planes to size an xBRZ image. The compact texture contains reconstructed pixels and the corresponding native band. Gradient taps still read the original atlas. Fragment sampling keeps the original texture bounds and translates to the cropped storage location only when loading texels. If a later draw needs more of the atlas, the cache expands its stored region and retains the old allocation through submission. Other draw geometry and reconstruction modes use the full image.

## Investigation notes

Restricting compute dispatches while keeping full-size output allocations gave 3.46 seconds against a 3.62-second baseline for the same short replay. The full allocation also continued to count against the reconstruction cache budget. Compact storage made the sustained improvement reproducible. One initial run gave similar times on both builds, so the comparison below records three replays per build and preserves the initial result separately from the warm replays.

At 4× with xBRZ textures enabled and the dedicated Wasm backend, slot 5 replayed vblanks 10438–10487 in the same Mexico stage combat scene. The baseline took 3.60, 3.52 and 3.43 seconds. The candidate took 1.25, 1.12 and 1.08 seconds. Each replay presented 47 frames and emitted zero JavaScript regions. The native scanout and the entire 4× color target checksums matched across all six replays. A separate 3.8-second warm sample presented 185 frames. The title remains in the slow category. The scene still spends time on texture lookup and upload, and the measurements cover one stage.

## Verification

- The new GPU regression fails with region selection disabled and passes with the fix. At 2× and 4× it checks compact allocation, cache expansion and reuse, and pixel parity with full reconstruction.
- Build and 1,137 unit checks passed. All 12 isolated-server checks passed outside the local socket sandbox.
- All 74 WebGPU scaled-edge checks and three Wasm PSP rendering fixtures passed on the host adapter.

## Execution metadata

- Date 2026-12-28
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
