# Run PSP subinterrupt monitors around guest handlers

## Problem

The primary interrupt profiler tracked elapsed Count ticks, while the firmware's separate subinterrupt monitor exports and per-slot counts were absent. Firmware invokes the before callback with seven arguments, including the handler address and the current user interrupt stack depth. It invokes the after callback with the handler result in place of its address. A registered subinterrupt inherits the primary line's logging flag, and the before monitor increments the stored count when that flag is enabled. [uOFW InterruptMan](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/interruptman.c) · [Firmware NID catalog](https://pspdev.github.io/psplibdoc/modules/interruptman.prx_InterruptManagerForKernel.html)

## Change

The 2.80 and 6.60 monitor NIDs install or remove independent guest callbacks. Both the direct kernel subinterrupt entry point and the automatic dispatcher for registered guest subinterrupts use the monitors. A direct handler runs through imports until its guest return so the after monitor receives its actual result. The query exposes the per-slot count even after the last handler for an emulated line is released. Re-registration picks up the line's current flag, and clearing the primary log leaves the subinterrupt counts available. The subinterrupt monitor measures calls. The primary profiler provides the elapsed timing fields.

The trace reports the nesting depth of the emulated user interrupt stack. The physical PSP callback GP, nested hardware interrupt delivery, and the arguments individual resident drivers pass to subhandlers remain open.

## Verification

- The new MIPS regression initially failed on the missing monitor NID on all three backends. All 22 focused tests now pass. The new cases cover independent hooks, the seven registers, a kernel handler containing an import, inherited logging, VBlank dispatch, a nested user stack, release and re-registration, and primary log clearing.
- A MIPS ELF using normal import linking passed on JavaScript dynarec, interpreter, and Wasm in Node headless mode. It verified a synchronous call and delivery through the VBlank scheduler, then removed profiling and observed further ordinary handler calls. A portable state probe restored the registered monitor and existing call counts on all three backends and added another real invocation.
- The production build, 1,361 unit cases, and 12 serving checks passed. Twelve captured PSP cases passed on each backend, covering subinterrupt registration, release and enable, VBlank, GE callbacks, COP0 and alarms and virtual timers.
- The audit of the pinned references reports 446 pending pairs, with 322 unregistered, 121 partial local behaviors and three local placeholders. Per-line logging now includes inheritance for subinterrupt registrations. The newly implemented monitor installation remains partial pending physical compatibility checks.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
