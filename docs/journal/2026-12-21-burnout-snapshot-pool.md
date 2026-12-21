# Avoid a mapped readback when small transfers pin older frames

## Problem

The first World Tour event in Burnout Dominator (Europe, ULES00703) slowed down on the sunlit bend at 4×. While stopped at a wall, Chrome presented 90 frames in 3.002 s with no synchronous downloads. While driving, both the two-row CLUT and large color/depth downloads appeared.

## Investigation

The large reads came from publishing an overlapping 512×128 color target at `0x04110000`. The usual overwrite logic was already correct. A mapped snapshot lacked a buffer, so it forced the old depth write through RAM. Logging the allocator revealed that shrinking TRXKICK rectangles at `0x04170000` kept several snapshots alive for as little as one row each. The 16-buffer pool ran out before allocating the next effect. Pausing by the sun only reproduced the palette reads.

A temporary larger pool reached 17 live snapshots. Restoring the original allocation code in the running worker was an invalid control because the extra buffer remained in the pool. Repeated the comparison from fresh workers.

## Change

Limit the on-demand readback pool by both count and actual bytes. Allow up to 24 buffers, including room for up to 16 retained transfer sources, within the previous worst-case 40 MiB for sixteen 512×512 packed surfaces. Retire idle mismatched buffers before allocating a new layout. No change to ownership, readback contents or the mapped fallback when a limit is reached.

## Verification

- The regression first failed at the seventeenth live page. It now covers 24 ordinary pages, recycling, growth to 16 full-height pages and a mixed-size allocation that would exceed the budget.
- Built the player and passed 493 unit tests, two player/server checks, 58 standalone WebGPU cases and 31 PSP graphics, display and VRAM cases.
- In two new worker sessions, restored slot 2 and held Cross for 17.503 s. Before the change the game presented 475 frames (27.1 FPS) and fell back 150 times, each causing a 512×544 download. Afterward it presented 510 frames (29.1 FPS) and made zero such downloads. Peak occupancy was 17 buffers of 1,392,640 bytes with 12 pending transfers.
- The 512×2 CLUT read at `0x04176000` remains. Its count varied from 47 to 53 as the car traveled further. The local game stays in `ingame` pending further review. Ordinary layouts can now hold more memory than the former 16-page limit. Allocation is lazy.

## Image check

## Screenshots

Restored slot 4 during the first challenge with the pause menu open at 4×. Both PNGs have identical bytes. The performance measurements use the moving car in slot 2.

![Before, Burnout Dominator paused above the sunlit curve with the flare across the car](./images/2026-12-21-burnout-snapshot-pool/before.png)

![After, Burnout Dominator paused above the sunlit curve with the flare across the car](./images/2026-12-21-burnout-snapshot-pool/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
