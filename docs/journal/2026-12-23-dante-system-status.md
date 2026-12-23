# System status during Dante's Inferno startup

## Problem

The Spanish disc ULES01388 never submitted a frame. VBlanks continued and the sole runnable thread, user_main, spun at `0x08903bd0`. After checking CPU interrupts it passed a 28-byte stack record to ThreadManForUser NID `0x627E6F3A`. The unresolved call left the status word at offset 4 set to `0xffffffff`. The guest requires zero before creating its heap. Two other unresolved imports concerned display hold and a network dialog, but neither was on this path.

## Change and references

Implemented `sceKernelReferSystemStatus` in [ThreadManForUser](../../src/hle/module/threadman/ThreadManForUser.ts). Return the normal status and the supported portion of the structure without crossing a short buffer. Keep guest idle time, idle wakeups and thread and VFPU owner changes in [ThreadManager](../../src/hle/manager/thread.ts). Resuming another host slice on the same thread leaves switch counts unchanged. Existing states initialize the new counters lazily.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceKernel.cpp#L710-L729) clears a 28-byte record. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/ThreadManForUser.java#L4334-L4341) sets zero status and uses a [variable-length record](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceKernelSystemStatus.java#L19-L48). Neither implements hardware-level performance counters. The values here are estimates from the guest scheduler, with idle time in system clock microseconds.

## Verification

- The regression initially failed at NID resolution. It checks a dirty stack, guard words, short writes, pointer validation, two switches and a 500 µs idle interval. The first idle assertion included the scheduler's initial wait during emulator startup. Checking the delta isolates the requested interval.
- Build, 607 unit tests, 11 server checks and 53 PSP thread, callback and scheduling tests passed.
- Booted in an isolated Chrome profile with JavaScript dynarec and both workers. The Spanish title screen accepted Start and a new game on Fanático. Played through the intro and attacked enemies at the first combat tutorial. The HUD showed 21–23 FPS there. Classified as ingame. Subsequent chapters and sustained frame rate remain unchecked.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
