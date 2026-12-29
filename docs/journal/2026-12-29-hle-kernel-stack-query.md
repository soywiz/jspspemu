# Report the guest kernel stack's live size and watermark

## Problem

Kernel ThreadMan lacked `sceKernelCheckThreadKernelStack` and `sceKernelGetThreadKernelStackFreeSize`. Jpcsp returns 4096 for the live check. The firmware and PSPSDK identify the two kernel exports, while the pinned PPSSPP implementation of the related user check derives the current size from the guest SP. The physical PSP stack guard and syscall-stack behavior remain unverified. [Kernel thread SDK](https://pspdev.github.io/pspsdk/group__ThreadmanKern.html) · [Firmware exports](https://pspdev.github.io/psplibdoc/modules/threadman.prx_ThreadManForKernel.html) · [Jpcsp kernel ThreadMan](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/ThreadManForKernel.java) · [PPSSPP thread implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelThread.cpp)

## Change

The live check measures the distance from the active kernel stack base to SP and accepts equivalent mapped PSP addresses. The free-size query scans the fill in the selected thread's active kernel stack beyond the stack header, sharing the scan with the existing user export. An extended kernel stack participates for its lifetime. Both imports report an invalid stack address when the selected thread has no active emulated kernel stack. Dedicated syscall stacks for user threads remain unmodeled.

The two NIDs resolve through `ThreadManForKernel`. Its wrapper reexports the existing ThreadMan functions so their guest state and providers are shared with `ThreadManForUser`.

## Verification

- The new regression initially failed on the missing live-check import on all three CPU backends. The final focused run passes all 14 cases. The new cases exercise mapped SP aliases, an out-of-range SP, a peer thread's watermark, a guest callback with an extended stack and restoration to the original stack.
- A MIPS kernel ELF using the ordinary Node loader passes on JavaScript dynarec, interpreter, and Wasm. It changes SP, writes the guest stack, calls the real imports inside the temporary stack callback and verifies the returned sizes after the callback. Portable snapshots recorded with both `677245ed` and the new build restore on each backend. Guest code queries the restored active stack and then returns to the original stack.
- The production build, 1,358 unit cases and 12 serving checks pass. Eight hardware-captured PSP cases pass per backend, covering stack fill and extension, thread wait and exit, ThreadMan IDs, interrupt dispatch and virtual timers. The captures cover the neighboring user thread behavior, with the two kernel NIDs verified by the new ELF.
- The audit reports 446 pending pairs, with 322 unregistered, 121 partial local behaviors and three local placeholders. `4FE44D5E` moves from unregistered to partial. The additional firmware export `D890B370` enters the local partial list.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
