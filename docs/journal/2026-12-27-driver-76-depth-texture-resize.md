# Keep queued depth texture uploads valid across framebuffer replacement

## Problem

Repeatedly restoring Driver 76 (Europe, ULES00740) while applying the render scale could close the game. Chrome reported that a destroyed WebGPU buffer was used in a queue submission. The error also occurred before the worker VFPU matrix change.

The labeled buffer trace identified a 1,114,112-byte conversion buffer. A queued depth-backed texture retained its source snapshot and decoder after a framebuffer size change. Resizing disposed the old framebuffer and destroyed its shared conversion buffer. The queued texture still used the same decoder, which returned that destroyed buffer during upload.

## Change

Textures decoded while the source framebuffer is live keep using its shared scratch buffer. If the framebuffer has already been retired, the queued texture owns a fresh conversion buffer and releases it with its other upload resources. Depth textures, packed RGB565 data and reinterpreted color textures use the same ownership rule.

## Verification

- The WebGPU regression first failed with the destroyed-buffer validation error. It now queues a mirrored depth texture, uploads a sibling, retires the framebuffer and verifies every decoded RGB565 sample in the queued upload. There is no CPU readback during either upload.
- Build, 664 unit checks, 12 serving checks and 100 WebGPU framebuffer, depth and edge checks passed. The PSP depth precision, depalettization and render-target screenshot cases passed 3 of 3.
- The isolated Chrome replay failed on the first repeated scale-and-restore cycle before the fix. After the fix, all 14 cycles restored the same driving state at scales from 1× to 4×. The game remained active and Chrome reported no destroyed-buffer error. The title still needs performance work at 4×.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
