# Jackass and CLUT32 framebuffer bands

## Problem

The camera in Pachinko Precipice appeared frozen. On a normal-speed isolated run it advanced at 1.8–2.7 presentations per second. A GE worker trace counted 643 synchronous readbacks across four frames. The post-process splits a 512 × 512 texture into sprite bands, looking up channels through separate palettes. The GE fetched a full MiB of indices for each missed band.

## Change and investigation

- Reused the framebuffer CLUT32 compute path for exact nearest 1:1 sprites with a nonzero first source row. Require one live RGBA8888 snapshot covering the sampled rows and retain the original V coordinates. Linear filtering and partial ownership keep their fallback. PPSSPP `ee224a78` in `GPU/Common/TextureCacheCommon.cpp` also pairs CLUT32 with 8888 framebuffers. Jpcsp `00ac4d6d` distinguishes native CLUT support in `VideoEngine.java`.
- Interior bands alone gave 6 FPS. Of 347 remaining downloads across eight frames, 335 were 34-row color and stencil reads. The final sprite addressed rows 256 through 319, but the inclusive scissor ended at 271. Propagating the actual last source row eliminated these downloads.

## Verification

The new partial and clipped band regressions each failed before their respective changes. A Deno WebGPU case also failed before the change, then matched all 4,096 pixels for each of four independent palettes. The build, 652 unit tests, 12 player/server tests, 27 WebGPU restore tests and 19 PSP graphics cases passed.

Chrome with WebGPU at 4× from slot 2 reached 20.9 FPS over 4.35 seconds in the same camera sequence. A separate 35-frame trace had no synchronous canvas downloads. Start opened pause and returning reached the stunt objectives. This performance change has no intended visual difference.

## Remaining risks

After confirming the objectives, the countdown stalled for a separate reason. The FMOD streamer called ATRAC decode 13,800 times in a 1.25-second sample while the GE was idle. The game stays in the stall category pending that investigation.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
