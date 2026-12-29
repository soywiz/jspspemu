# Return explicitly from PSP timer handlers

## Problem

Guest alarm and virtual timer handlers could return through their supplied return address. A direct import of `_sceKernelReturnFromTimerHandler` had no handler in JSPspEmu. PSPSDK describes this void syscall as a timer handler return. PPSSPP reports an unexpected call and Jpcsp marks it unimplemented. [PSPSDK](https://pspdev.github.io/pspsdk/group__ThreadMan.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelVTimer.cpp#L506-L508) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/ThreadManForUser.java#L3515-L3519)

## Change

Register `ThreadManForUser/0x0E927AED` and leave active alarm and virtual timer callbacks through the existing interrupt return. The dispatcher takes the handler result from `$v0` before restoring the interrupted registers. Positive alarm results rearm the alarm and zero cancels it. A nonzero virtual timer result advances its schedule and zero removes its handler.

The interrupt manager selects timer handlers by interrupt line and the existing result callback. This also covers timer handlers restored from older saves. In ordinary guest code and on a raw subinterrupt the syscall leaves `$v0` intact and continues. The firmware response to direct calls outside timer callbacks is unverified.

## Verification

- The guest regression failed on the missing export on all three CPU backends. It now covers rearming, cancellation, control flow after the syscall, and a raw subinterrupt on the same timer line. The first raw-subinterrupt probe lost its result pointer because it kept it in a syscall-clobbered argument register. Moving the pointer to a saved register verified that the raw handler continues and writes the expected result.
- A separate ELF passed through the normal Node headless loader with JavaScript dynarec, interpreter, and Wasm. Its timer callbacks call the actual imported stub. The program checks the repeated alarm and virtual timer callbacks and their final removal.
- The production build, 1,322 unit cases, and 12 serving checks passed. Seven captured PSP alarm and virtual timer cases passed on each backend. The captured tests use normal handler returns. A physical PSP capture of a direct syscall is still needed.
- The pinned audit reports 431 pending pairs. It now lists 327 unregistered pairs, three local placeholders, and 101 partial implementations. The timer return remains a partial implementation pending hardware verification.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
