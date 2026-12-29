# WWE SmackDown vs. Raw 2006 exhibition performance

## Verification

Booted the European release from a local ISO in headless Chrome with Apple WebGPU and the dedicated Wasm compiler worker. Created a profile in a fresh browser session, chose Exhibition, Single, No Manager, and started Undertaker versus Triple H in the SmackDown arena. Both CPU-controlled wrestlers advanced from their entrances and the pre-match face-off into an active match. The ring, wrestlers, HUD and match clock were visible.

A stretch of the entrances presented 179 frames in 9.23 seconds over 360 emulated vblanks at 4×. During the active match, consecutive 480-vblank windows presented 239 frames in 10.42 seconds at 1× and 239 frames in 10.37 seconds at 4×. Both sustained about 23 presentations per second, with a vblank interval around 58 ms at the 95th percentile. Lowering the scale did not recover speed in this run. The two samples follow different parts of the same match and do not isolate the bottleneck. New Wasm entries were still being compiled in those windows.

## Classification

Moved the ISO from `@untested` to `5. slow` and verified its inode and byte size. The test covered one offline exhibition with browser audio muted. Player-controlled matches, other modes and audio quality still need coverage. A repeated checkpoint with CPU and GE profiling would let the same busy sequence be compared at both scales.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
