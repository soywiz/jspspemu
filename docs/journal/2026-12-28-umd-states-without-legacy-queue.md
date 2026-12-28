# Handle saved UMD state with or without the legacy queue

## Problem

The [queue anchor fix](2026-12-28-hle-umd-save-state.md) restores states from before UMD waits moved to the shared MediaMan event flag. States saved by the intervening build can contain an undefined queue. Restore applies that value, so a later drive status change or cancellation still has to handle an absent queue.

## Change

Keep the queue anchor initialized on a fresh game launch and check for the queue before updating or cancelling any restored waiters. New waits use the MediaMan event flag.

## Verification

- The regression serializes a suspended UMD waiter with the original queue layout. It fails during validation on `26e91a74`. With the anchor restored, setting the requested drive status bit wakes the thread in a fresh emulator.
- A second regression restores a state with an absent queue and exercises both a status update and cancellation. The update fails at `waiters.cleanup()` on `7303b9f7` and both operations pass with the guards.
- Chrome restored the existing Resistance: Retribution slot 4 checkpoint at vblank 37,205 in the Wasm backend without a page exception or error dialog.
- The production build, 1,171 unit tests and 12 serving tests passed. The UMD API, wait and registration fixtures passed on both Wasm and the interpreter.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
