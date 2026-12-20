# Keep scaled scene detail during Naruto's shadow transfers

## Problem

The first field tutorial in Naruto Shippuden: Ultimate Ninja Impact had coarse, dotted outlines at 2×. A GE trace showed two 64 × 64 RGBA5551 saves and restores per frame on 512-pixel strides. Each return from RAM reloaded the entire active color and stencil image from native VRAM. Samples outside the shadow area lost their extra resolution.

## Investigation and change

Suppressing untextured mesh draws removed the outlines themselves. Reversing culling produced a black silhouette. Skipping the full-screen effects left the dots in place. Restricting color uploads to the first 64 rows restored detail elsewhere. PPSSPP's `FramebufferManagerCommon::NotifyBlockTransferAfter` likewise uses the destination rectangle. Jpcsp handles the transfer dimensions and pitches in `VideoEngine.executeCommandTRXKICK`.

Memory now recognizes consecutive equal-length writes at the target pitch. The WebGPU renderer packs just those bytes and uses the existing restore shader at the destination origin. Since stencil transfers cover the entire aspect, it copies the live stencil to a GPU buffer first and changes only the affected words. This also keeps detail on the same scanlines as the patch.

## Before and after

Both images show the third presented frame after restoring the isolated browser's slot 5 without input, at 2×. Disabling the patch reproduced the original image byte for byte.

![Before, thick broken pixels along Naruto's arms, legs and the fence](images/2026-12-20-impact-color-patch/before.png)

![After, finer outlines on Naruto and more detail on the fence and trees](images/2026-12-20-impact-color-patch/after.png)

## Verification

The same 16 seconds of the jump tutorial averaged 27.57 FPS with full restores and 29.87 FPS with patches. Both runs advanced the guest clock at 100%. Each restore uploaded 8,192 bytes of pixel data instead of 2,785,280 bytes of scaled color and stencil. The jump registered in the tutorial. The game moved from `0. no-boot` to `ingame`.

A real WebGPU test first failed when a blue neighbor became zero. It now checks both color samples and stencil around a nonzero origin, the patch contents and the byte count. A memory test rejects skipped, shifted and uneven runs. The build, 355 unit tests, 28 standalone GPU tests and 14 PSP graphics cases passed.

## Remaining risk

Irregular or unaligned writes, target swaps and explicit invalidations retain the existing fallback. The game still reads pixels back for its outgoing transfers. Thin lines can still alias at the selected resolution.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
