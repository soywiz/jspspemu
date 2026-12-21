# Resolve the thread run status import in Ace Combat X

## Problem

The European release (UCES00423) reported an unresolved ThreadManForUser import at 0xFFC36A14. The campaign already reached the first sortie before the change. The missing entry would fail if called. The flight test alone did not establish that the game used it in that mission.

## Change

Implemented sceKernelReferThreadRunStatus with the compact 44-byte layout, current-thread alias, priority, wait information, wakeups and counters. The standard thread status call now shares the same wait and counter writers. Accumulate elapsed guest microseconds in each execution slice, including syscall exits, and count releases into waits. Older snapshots start with zero for absent counters. Preemption fields remain zero because a host slice ending does not imply a PSP preemption.

Compared [PPSSPP's run status and time accounting](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceKernelThread.cpp#L1328) and [Jpcsp's writer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceKernelThreadInfo.java#L433). Followed PPSSPP for the fixed-size write and invalid pointer result. No hardware fixture in the local thread suite exercises that compact call.

## Verification

The NID and semaphore snapshot regressions failed before implementation. Build, 529 unit tests and four server checks passed. The first run of 18 thread fixtures differed on one same-priority wakeup in termsuspended. Four isolated repetitions and two complete repeats passed unchanged. The source of that timing variance remains open.

Played the Spanish campaign through the briefing and into the F-4E sortie in Chrome with WebGPU at 4× and the default JavaScript and GE workers. Measured 207 presentations in 6.902 seconds and 413 vblanks. The guest advanced 6.906 seconds in 6.907 host seconds. There was one 512 × 544 readback per presentation. After a reload and restore, all 469 callbacks on the active audio channel carried samples over ten seconds. These probes ran before the HLE change.

On the rebuilt player with no probe, the warning disappeared, slot 2 from the earlier build restored in flight, and the plane accelerated, rolled and fired missiles. The HUD showed 50 remaining from 52 at 30 FPS.

Moved the local disc from @untested to perfect for the tested route. Later missions, multiplayer and audio fidelity by ear are unverified.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
