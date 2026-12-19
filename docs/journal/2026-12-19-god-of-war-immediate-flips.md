# Present completed immediate flips before the next vertical blank

## Problem and reference

Attica requested nearly 59 immediate framebuffer swaps per second, but several updates could replace one another before the worker presented at vblank. [PPSSPP's display implementation](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceDisplay.cpp#L1175-L1206) can flip immediately for an immediate framebuffer update. Its NEXTFRAME path still latches the address.

## Change

Pass a changed, nonzero immediate framebuffer address to the split GE worker with the existing write barrier. Present only when all lists and draws have finished. The vblank path still handles pending draws, same-address rendering and latched updates. The resident surface check suppresses redundant copies. Leave the guest clock, vblank interrupts and framebuffer swap pacing intact.

## Verification and risks

The new regression initially missed both immediate flips. It now covers a latched request, two distinct immediate swaps, repeated addresses and a stalled list. Build, 281 unit tests, isolated-server checks and seven PSP display and GPU cases passed.

At 2×, slot 2 in Attica ran at 59.19 FPS over 25 seconds of warm movement and attacks. The final 18 seconds averaged 59.66 FPS at 100% guest speed. The cold run started at 43.45 FPS for the first six seconds. An independent eight-second video traced 468 presentations, all with increasing render epochs, no WebGPU fallback and no mode changes. The 480 recorded video samples contained no dark frame below 60% of both neighbors. The contact sheet showed the soldiers, weapons, HUD and tutorial. This checks the first fight, not every effect in later stages. The main-thread player still uses its existing presentation path.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
