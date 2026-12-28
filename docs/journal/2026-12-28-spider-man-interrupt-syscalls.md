# Reduce interrupt syscall overhead in Spider-Man 3

## Investigation

In the first Spider-Man 3 combat encounter at 4×, the worker attempted about 1.80 million linked Wasm dispatches. Two guest import stubs accounted for about 661,000 of the 776,000 fallbacks. Disassembly found `jr ra` followed by a syscall in its delay slot at both addresses. The runtime syscall table identified `sceKernelCpuSuspendIntr` and `sceKernelCpuResumeIntr`. A separate instrumented replay recorded about 330,923 calls to each, using 195 ms combined before accounting for lookup and dispatch. The instrumentation adds its own timing overhead.

PPSSPP restores interrupts from the low bit, then services pending interrupts and requests a reschedule when enabled. Jpcsp routes both resume exports through the same implementation. [PPSSPP interrupt implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelInterrupt.cpp#L83-L132) · [Jpcsp Kernel_Library](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/Kernel_Library.java#L44-L82)

## Change

Generated import stubs use the cycle check from other dynarec entries. It can yield at a pending timer or resolve a register hazard before the syscall. The return resets the PSP's caller registers and HI/LO using indexed stores for the fixed set of registers. The interrupt exports use the existing synchronous native wrapper. The reschedule check compares the clock with its deadline and visits the current thread list without allocating a predicate.

## Verification

- The new regression exercises a due timer at an import stub, then resumes through the same stub and checks the syscall result, return PC, guest cycles and register clobbering. The baseline made two boundary calls where the changed path needs one. All 33 focused dynarec tests passed.
- In a synthetic Node.js 25.8.0 test with a shared register array, two million reset sequences took a median of 47 ms with `fill`, 27 ms with `set`, and 10 ms with indexed stores. The browser comparison uses complete replays rather than extrapolating these timings.
- Two alternating Chromium series replayed vblanks 8818–8944 from the same slot at 4× with xBRZ. The combined warm median fell from 2,844 to 2,813 ms (1.1% higher throughput). The cold median fell from 3,074 to 3,029 ms. All 20 replays recorded 378 enqueues, 156 presentations including lead-in, and byte-identical captures. Enqueue wait stayed close to 0.65 seconds warm. The encounter still runs below the original rate.
- The first comparison attempt left the baseline CPU worker without its inspection hook because the route callback did not load it. Serving a pinned bundle containing the hook corrected the failure. No timings from that attempt were used.
- The web build, full unit and serving suites, and nine selected PSP fixtures passed. The same nine fixtures passed in interpreted mode, covering interrupt masking, vblank, waits, dispatch, timers, and instruction-cache invalidation.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
