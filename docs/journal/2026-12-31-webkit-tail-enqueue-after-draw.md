# Acknowledge clean WebKit GE enqueues between draws

## Problem

Spider-Man 3 combat at 4× left the emulated CPU waiting for GE list IDs. In an instrumented warm WebKit replay, 694 shared-mailbox enqueues spent 1,861 ms waiting in total, including 1,833 ms before the GE began handling them. The 90th-percentile dispatch delay was 5.54 ms. The GE spent about 108 ms uploading buffers and 2 ms submitting commands in the same interval.

## Change

The WebKit GE worker can accept a tail enqueue once the previous draw finishes encoding and publishes its VRAM ownership. The old list retains the runner while the FINISH callback completes. Enqueues that depend on pending port messages, add to the head, or change VRAM use the normal ordered handler. The draw loop retains its 8 ms bound on continuing immediately across host barriers.

An earlier prototype polled every 64 batches inside draw encoding. It reached 57–58 FPS in the warm combat scene and could release the guest while a host draw still used shared VRAM. A prototype that protected all VRAM during early acknowledgement fell back to about 48–50 FPS. Deferring the draw by a microtask without admitting the enqueue also stayed near 48–50 FPS.

## Verification

- Replayed 360 guest vblanks with the same combat checkpoint and inputs in headless WebKit with Wasm. In the clean run, first restore rose from 42.8 to 47.3 FPS and the two warm restores rose from 46.3 and 48.8 to 54.0 and 55.1 FPS. The last warm replay presented 358 frames on each build. Its 95th-percentile frame interval went from 22.74 to 20.14 ms, and the final captured images had a normalized RMSE below 0.00006. Both cold runs still included a pause of about 160 ms.
- The instrumented warm replay reduced the dispatch p90 to 3.54 ms and average dispatch wait from 2.64 to 1.85 ms per enqueue. That run presented 349 frames on the candidate and 358 on the control. Presentation counts varied with the instrumentation and restore. Separate baseline captures also ended at different combat animation frames. The last clean replay provided the closest comparison.
- Headless Chromium reached 59.6 FPS in the warm combat replay. A separate headless WebKit replay advanced 240 guest vblanks in WipEout Pulse's Moa Therma race at 4×. The first restore ran at 55.5 FPS on the control and 55.3 FPS on the candidate. Both warm restores ran at 59.3 FPS and presented 238 frames.
- Both new GE regressions failed on the preceding revision and passed with the fix. The build, 1,817 unit cases, 15 local server cases, and 9 selected PSP GE and rendering integration cases on each of Wasm and the interpreter passed. The two game replays used the desktop browsers and their local files.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
