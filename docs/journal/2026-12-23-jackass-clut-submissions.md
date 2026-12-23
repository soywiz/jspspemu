# Grouping independent GE channel lookups in Jackass

## Problem

The stunt now ran continuously but only at 17–18 FPS. A 41-frame trace measured 9,233 command submissions and 327 queue fences. Both worker profiles showed significant idle time. In a separate trace 3,375 of 3,390 transfers came from the PRIM texture hazard check. Fixing ATRAC had removed the stall, while repeated rendering barriers still serialized almost every small sprite.

## Change and investigation

PPSSPP `ee224a78` pairs RGBA8888 framebuffers and CLUT32 lookups in `GPU/Common/TextureCacheCommon.cpp`. Jpcsp `00ac4d6d` considers native shader lookup for 32-bit indices in `VideoEngine.java`. Here each 32 × 64 sprite reads exactly one byte of its own framebuffer pixel and writes only the corresponding RGB channel. The three shifts are 0, 8 and 16. Treating every sprite as reading the entire texture created false dependencies.

In fast rendering, validate the same vertex pair used for the draw. Keep a bounded run moving left to right on one row with the same framebuffer and independent color channels. Preserve draw order. A repeated channel, partial overlap, displaced sample, filtering, incompatible mask or any unrecognized draw keeps the regular barrier path. The temporary run is attached to the current batch array, so submitting or restoring starts fresh.

## Verification

- Before the change the regression submitted five independent sprites separately. It now submits them together and retains barriers for all six negative cases, including accurate mode.
- Build, 654 unit tests, 12 player/server tests and 19 PSP primitive, palette and stencil cases passed.
- A Chrome WebGPU trace at 4× measured 367 command submissions and 62 fences over 62 displayed frames. Reloading slot 4 and holding right tilt gave 35.3 FPS over six seconds with the counter reaching 38 FPS. The stunt timer and scoring advanced.

## Remaining risks

Large sequences still cost significant GPU time. A 16-frame sample showed 3,600 palette conversions using only 16 palette snapshots. The title remains in the slow category. No visual difference is intended.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
