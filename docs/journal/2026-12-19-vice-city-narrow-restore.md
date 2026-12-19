# Restore narrow RGB565 targets from mixed GPU and CPU data

## Problem

Driving through Fort Baxter reuses only part of a 64×64 target for commands. Clipping removed the spurious read at the end of the target. Restoring the next draw still downloaded the untouched suffix of the image about 20 times per second. The GPU restore code assumed that each snapshot row and each guest row covered 512 pixels.

## Change

Split surviving ranges at source row boundaries when the guest pitch differs from the packed snapshot pitch. Copy each aligned run from the old GPU snapshot and supply intervening bytes from guest memory. Pass the compact destination width to the restore shader and limit the dispatch to that width. Keep narrow RGBA8888 and unaligned word fragments on their existing paths.

## Verification and risks

- The new Deno test failed on a synchronous download in `uploadColorRows`. It now compares 2,048 output pixels at 2× after replacing two complete rows, a partial row and another word on a later row. The separate depth test still matches all 163,840 samples.
- The instrumented ride averaged 27.9 FPS. The ten-second trace had no synchronous framebuffer downloads after restoring the motorcycle save. This check covers the first mission and does not guarantee that all scenes avoid readbacks. Fragmented writes can require additional buffer copies.
- Build, 285 unit tests, server checks and ten selected PSP graphics and memory cases passed. In the 2× browser player, the initial eight seconds after loading averaged 20.6 FPS. Replaying the motorcycle inputs twice after warm-up gave 264 frames in 9.98 s and 285 in 10.03 s at 97.7% and 99.1% guest speed. Collisions varied between runs. A route with fewer turns reached 28.5 FPS. Standing near the motorcycle gave 239 frames in 7.99 s (29.9 FPS). The minimap, player and instructions were visible.
- Rechecked God of War in Attica after the shared renderer changes. The warm 2× fight with movement and attacks presented 1,484 frames in 24.996 s (59.37 FPS at 100% guest speed) and stayed on WebGPU. The final image showed the HUD, enemies and scenery.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
