# Verify Ys Seven in the harbor

## Finding

Restored the ship conversation in a clean player, advanced into Altago, walked along the dock, saved in isolated slot 3 and reloaded there. The harbor maintained 29–30 FPS with input. A stationary ten-second interval at 2× from that save measured 29.41 FPS at 99.79% guest speed. Moved the US disc from `5. slow` to `ingame`. Combat remains untested.

## Investigation

The minimap introduced a download per frame that the ship scene did not need. A 128-wide depth plane at `0x04130000` overlaps the tail of the declared color target at `0x04126000`. The 64×64 viewport suggested narrowing it, but projected draws still have LCD-sized scissors. The viewport alone is insufficient to exclude geometry.

A prototype separated four complete depth banks from the last partial bank. It passed a byte comparison and eliminated the download in `storeDepth`. The next `TRXKICK` immediately forced the same snapshot to RAM. Two 128×64 transfers read color and mirrored depth into `0x08c86100` and `0x090c53d0`. In the same guest interval (360–371 seconds), downloads went from 29.4 to 29.8 per second and enqueue time from 522 to 530 ms per second. Dropped the prototype and its experimental test. Deferring those transfers would need coherent handling of general-purpose RAM reads and writes.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
