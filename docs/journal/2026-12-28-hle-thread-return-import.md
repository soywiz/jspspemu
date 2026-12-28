# Resolve the ThreadMan thread-return import

## Change

The firmware places `_sceKernelExitThread` (`0x532A522E`) in `ThreadManForUser`. The import now reads `v0`, the completed entry function's return register, and uses the existing thread exit path. PPSSPP's explicitly called wrapper takes an argument. Jpcsp reads `v0` directly, consistent with the normal thread return ABI already modeled by JSPspEmu. [uOFW thread exports](https://github.com/uofw/uofw/blob/master/src/kd/threadman/exports.exp) · [Jpcsp thread exit](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/ThreadManForUser.java) · [PPSSPP thread exit](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelThread.cpp)

## Verification

- Both guest fixtures originally reported a missing export. They now pass a deliberately different value in `a0`, check that the thread becomes dormant, and observe the correct positive result and negative-return error through the regular thread status import.
- The build passed. Unit and server results were 1040/1040 and 12/12. The PSP captures `threads/threads/exitstatus`, `threads/threads/start`, `threads/events/create/create`, and `gpu/primitives/lines` passed in the JavaScript JIT and interpreter. The thread captures exercise ordinary entry returns and the fixture exercises the exact import.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
