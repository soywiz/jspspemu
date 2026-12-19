# Release concurrent GE waiters

## Prompts

> sigue optimizando otros juegos

## Problem

WipEout Pulse sometimes animated its loading screen indefinitely at 30 FPS. The main thread remained in sceGeDrawSync at 0x08810b5c while the loader continued to submit and complete lists. Saving in this state failed on a pending reply callback. Another boot reached the menu, then hit the same wait loading Moa Therma White. This ruled out a deterministic import failure or a low frame rate as the cause.

## Change

Both PPSSPP (cde820ca, Core/HLE/sceGe.cpp) and Jpcsp (00ac4d6d, sceGe_user.java) wake all threads waiting on a completed operation. The remote GE had removed each subscription while traversing the listeners, skipping every second waiter. Leave cleanup to list completion and draw signal retirement. Each signal completes once. No timing change or title exception is needed.

## Verification and limits

A stalled list with two draw and two list waiters reported only 2,3 before the fix and now reports 2,4,3,5. The build, 296 unit tests and 21 PSP GE queue, callback and signal tests passed. In the browser the same loading thread exited, the race started and a persistent state was written to slot 3. The starting grid still drops to around 4 FPS with a dark square in the corner. Keep this title under slow. An intentionally stalled list is a separate save boundary case.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
