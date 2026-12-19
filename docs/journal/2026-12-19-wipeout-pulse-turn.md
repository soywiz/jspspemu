# Keep WipEout Pulse's scene depth through the first turn

## Prompts

> parece que es un problema de load state o algo no?

## Problem and investigation

The [starting grid](2026-12-19-wipeout-pulse-grid.md) was fixed, but driving into the first turn exposed another black square behind the HUD. I initially dropped a separate depth texture because it made no difference on the clean starting grid. The turn exposed the problem even when driving from that grid on the previous build. Restoring a state saved in the turn also reproduced it.

The track uses a 512-wide depth buffer at `0x04110000`. An effect clears a different 128-wide buffer at `0x0415c000`. Both previously wrote to the same host attachment. The scene later tested depth against the effect's values. PPSSPP's `FramebufferManagerCommon.cpp` tracks the depth address and stride independently from color.

## Change

Track the two most recently used depth planes by address and stride. Allocate the second attachment on demand and start a new pass when a depth test changes planes, even for read-only tests. Preserve stencil with the color target and rebind the packing shader to the active depth texture.

## Visual comparison

These are the third presentations from the same isolated slot 5 in Moa Therma White, at 2× and 52.9 seconds on the race clock. Both captures precede any movement. The lap counter was visible in both. The track wall and sky behind it return with separate depth planes.

### Before · e727730a

![A black square covers the top left of the turn behind the lap counter](images/2026-12-19-wipeout-pulse-turn/before.png)

### After

![The banked wall, signs and sky remain visible behind the lap counter](images/2026-12-19-wipeout-pulse-turn/after.png)

## Verification and limits

The WebGPU regression read the effect's `0x1234` in place of scene depth `0x7531` before the fix. It now preserves both values and stencil across target changes. Driving from slot 4 with the experimental separation also recovered the turn. The two-plane cache bounds GPU memory usage. A third distinct depth plane can evict an older one, and overlapping subregions of different planes are not synchronized by this change.

The build, 299 unit tests, all three standalone WebGPU restore tests and 11 selected PSP graphics tests passed.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
