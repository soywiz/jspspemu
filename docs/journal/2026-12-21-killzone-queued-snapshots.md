# Give outstanding GE callbacks time to finish before a save

## Problem

The first campaign checkpoint in Killzone Liberation (Europe, UCES00279) repeatedly returned “The game is busy” after five seconds. All 153 attempts reached the worker and found it busy. There was no guest draw-sync waiter. The main thread waited on an event flag, and three to four queued lists advanced through FINISH callbacks. Restarting guest dispatch on every failed attempt let the game refill the queue.

## Investigation and change

Six immediate snapshot retries still missed the boundary. Holding dispatch paused for roughly 40 ms allowed the worker to finish its draws and the emulator to acknowledge their interrupts. A trial save initially encountered an extra callback installed by the timing probe. Removed the probe, made a temporary slot 5 for reproducing the checkpoint, then reloaded the page and workers before testing the actual fix.

`src/emu/ge_list_processor.ts` now holds a busy snapshot request until draw or interrupt completion leaves an idle queue. An actual stall hands control back to the guest. The 100 ms limit also allows a masked interrupt to make progress on the next attempt. This does not submit a guest draw sync, retire completed list IDs, or serialize an active renderer.

## Verification

- The new test in `test/gpuTest.ts` observed two replies instead of one before the fix. It now completes both FINISH callbacks in order and checks that one snapshot contains both completed slots. The existing stalled-list test still gets an immediate busy reply.
- Built the player and passed 472 unit tests and two server tests. All 11 PSP GE and 19 PSP savedata cases passed.
- Used the normal controls in Chrome at 4× with both workers to save slots 1 and 2 at successive tutorial prompts, slot 3 in the pause menu and slot 4 during the opening radio exchange. Reloaded the player, loaded slot 4 with 4/168 ammunition and walked to the stairs. Overwrote slot 3 and verified that loading it returned to the barrel beside the stairs.

## Limits

A list that requires guest intervention can still postpone a save. The existing overall timeout and network restrictions are unchanged. This test covers the opening of chapter one.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
