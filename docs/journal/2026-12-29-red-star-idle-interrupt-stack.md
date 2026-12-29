# The Red Star boots with a full user heap

## Problem

The European PSN release returned to the launcher with `Uncaught [object Object]`. A clean browser profile reproduced it on both CPU backends without Dropbox configured. Tracing the worker exposed a 4 KiB allocation failure when the scheduler delivered an interrupt with no runnable current thread. The game's fixed pool occupied almost all user RAM and the sound thread had already allocated its own stack. Earlier fixed-pool allocation failures returned PSP error codes as expected.

## Change

Allocate the scheduler's idle interrupt stack from kernel RAM. The scheduler still creates the context on first use and releases it on shutdown. PPSSPP creates its idle threads as kernel threads and allocates their stacks from kernel memory. Jpcsp creates idle threads with kernel attributes and installs their system stacks separately during boot. [PPSSPP thread implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelThread.cpp#L353) · [Jpcsp idle thread initialization](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/ThreadManForUser.java#L885)

## Verification

- The regression fills user RAM and delivers a GE interrupt whose guest handler records its stack pointer. It failed on the allocation before the fix. After the fix, the handler uses kernel RAM and a second interrupt reuses the same stack. All 1,385 unit tests and 12 serving tests passed.
- The primary interrupt, VBlank, alarm and virtual timer interrupt PSP autotests passed on Wasm.
- The control browser build reproduced the startup exception. The corrected build reached the save warning and title screen on both Wasm and JavaScript with a 4× render scale in headless Chrome with Apple WebGPU. On Wasm, a new profile saved successfully to the emulated Memory Stick and reached the first mission briefing.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
