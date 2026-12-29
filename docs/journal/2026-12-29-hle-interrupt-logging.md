# Measure primary PSP interrupt handlers

## Problem

The kernel interrupt query always returned cleared timing fields. Firmware starts collecting primary interrupt times after a guest installs the before and after hooks and enables logging on that line. Changing the registration default affects future handlers. The 6.60 wrapper samples COP0 Count around both hooks and the guest handler. [uOFW interrupt dispatcher](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/start.S) · [uOFW logging and query functions](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/interruptman.c) · [Firmware NID catalog](https://pspdev.github.io/psplibdoc/modules/interruptman.prx_InterruptManagerForKernel.html)

## Change

The kernel imports install and remove guest profiling hooks, select the registration default, enable or disable measurement per line, and clear the recorded count and times. The 56-byte handler record returns the count, total, minimum and maximum in emulated Count ticks. Releasing and registering a handler retains the accumulated statistics and applies the current default to the new registration. Sampling preserves the cached Count word outside of the existing Compare rollover handling.

The before hook receives the interrupt line, the handler's registered argument, the interrupted PC and the handler address. The after hook receives the handler result in the fourth argument and the interrupt depth in the fifth register. The current dispatcher runs primary handlers at depth one and uses the installing context's GP for hooks. Callback GP and elapsed ticks on physical hardware, nested hardware interrupts, built-in firmware handler descriptors and subinterrupt monitor behavior remain unverified or unmodeled.

## Verification

- The guest regression initially failed on the missing `sceKernelSetIntrLogging` export on all three CPU backends. It now covers the earlier and 6.60 NIDs, flags without an installed profiler, argument and hook order, cached Count preservation, distinct timings, record layout, re-registration, clearing and removal. All 19 focused interrupt tests pass.
- A MIPS ELF using normal import linking receives VBlank through the display scheduler, calls a kernel import from its profiler hook and checks the observable handler result and log. It passes in Node headless mode on JavaScript dynarec, interpreter and Wasm. A portable state probe restores the profiler and its statistics on each backend and collects a second sample.
- The production build, 1,352 unit cases and 12 serving checks pass. Fifteen captured PSP cases pass on each backend, including VBlank, GE callbacks, subinterrupt enable, interrupt dispatch, alarms, virtual timers, CPU clock changes and COP0 exception return.
- The audit of PPSSPP `29f0a23` and Jpcsp `00ac4d6` reports 445 pending pairs, with 323 unregistered, 119 partial local behaviors and three local placeholders. The pinned references omit these profiler imports. The two newly reviewed partial exports increase the pending total from 443.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
