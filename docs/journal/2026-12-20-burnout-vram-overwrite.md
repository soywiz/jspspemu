# Avoid fetching pixels replaced by a GE transfer

## Problem

With the sun visible in Burnout Dominator, the first World Tour event made four synchronous GPU downloads per frame. TRXKICK saved a 14×14 patch from the display to VRAM at `0x04170000` and copied it back after drawing a temporary effect. The return copy downloaded sixteen rows from the display just to overwrite 56 bytes per row.

## Investigation and change

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/GPUCommon.cpp#L2456-L2484) separates disjoint transfers from overlapping and wrapping copies. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3410-L3473) tracks when a TRXKICK sequence needs a GE download. Our fast overwrite path only accepted a RAM source.

Use the existing VRAM overwrite path for any disjoint physical run ending in VRAM. Resolve the source with a read-only view and invalidate exactly the copied destination bytes. The next CPU read can still resolve the surrounding pixels. Preserve the GE overlap and noncontiguous mirror paths.

## Verification and limits

- The new regression downloaded the old destination on the first partial transfer before the fix. It now checks a strided copy and a full replacement, including a pending source and preserved padding.
- In the same paused Chrome scene at 2×, routing disjoint copies through the overwrite path changed 148 downloads in 37 frames to 147 in 49 frames. The source, an indexed texture and a palette still require synchronization.
- Build, 415 unit tests, isolated-server test and 13 PSP cases passed, including overlapping and mirrored GE transfers.

## Screenshots

Pause on the first left bend with the sun above the chevrons. The in-session comparison keeps the car, flare and shadows fixed while changing the transfer path.

![Before, Burnout Dominator paused with the sun over the bend](./images/2026-12-20-burnout-vram-overwrite/before.png)

![After, Burnout Dominator paused with the sun over the bend](./images/2026-12-20-burnout-vram-overwrite/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
