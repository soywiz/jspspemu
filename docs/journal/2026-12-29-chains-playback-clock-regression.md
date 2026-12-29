# Verify the playback clock in Chains of Olympus combat

## Replay

The WWE playback clock fix gives active frame pacing more time to recover after a stalled frame. I checked its effect in the same playable Attica fight used for the earlier Chains of Olympus comparison. Each sample restored the European release checkpoint at vblank 45,041 and replayed the same attack and movement input for 600 vblanks. Headless WebKit used Apple WebGPU, dedicated Wasm, native-size textures, and no FSR, FXAA, or frame generation.

## Verification

| Build and render scale | First run FPS | Repeated run FPS | Longest vblank interval, first and repeated |
|---|---:|---:|---:|
| Before playback change, 1× | 55.87 | 59.37 | 337.5 ms, 28.9 ms |
| Published playback change, 1× | 55.69 | 59.27 | 351.0 ms, 30.0 ms |
| Published playback change, 4× | 46.62 | 49.16 | 345.2 ms, 56.8 ms |

Both warmed 1× runs completed the same guest interval in 10.02 seconds and presented 594–595 images. The warmed 4× run advanced the same 600 vblanks in 10.05 seconds and presented 494 images. The 1× results stayed close with the timing change. The 4× replay still presented fewer images per guest vblank and the cold hitch persisted with either render scale.

All six samples finished with zero generated JavaScript regions and zero Wasm failures. These measurements cover the same scripted fight in Playwright WebKit. Sustained 60 FPS and confirmation in the installed Safari browser are still open.

The later [texture row dependency fix](2026-12-29-wwe-webkit-ge-render-dependencies.md) ran the same 4× fight in WebKit. The first pass reached 46.49 FPS and the repeated pass reached 50.70 FPS. Both generated zero JavaScript regions and reported zero Wasm failures.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
