# Reattach the GE worker before resuming a restored game

## Problem

In the default split-worker player, loading the same God of War combat state could leave GE list decoding on the CPU worker. That path sent each batch to the render worker and flushed VRAM back after each batch, dropping the fight to about five presented frames per second.

## Change

After applying guest memory and restoring the display image, the emulator attempts to reattach the GE worker while guest scheduling is paused. The normal later retry stays available for snapshots with pending GE work. The restore callback runs even if the snapshot has no display image.

## Verification

- The save-state regression checks that the display callback runs after guest memory is restored, both with and without a display image. The test for a snapshot without an image fails with the old call condition.
- In the Attica save, the early attach put GE list decoding and rendering back on the GE worker. The combat presented 14–15 new frames per second with the JavaScript dynarec and 2× render scale. The profiling run that stayed on the fallback path presented 5–6.
- The build, 254 emulator unit tests, and isolated-server test passed.
- A separate eight-second fight recording at 2×, including a nine-hit combo and the red orb tutorial, showed 106 newly presented frames in order, no switches to the RAM canvas, and no backwards jumps in the recorded surface generations.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
