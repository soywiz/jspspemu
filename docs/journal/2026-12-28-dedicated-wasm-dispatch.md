# Dispatch the Wasm backend independently of the JavaScript recompiler

## Problem

Selecting Wasm used the shared Wasm block cache, but a miss still created a JavaScript region. Restoring a MediEvil save in Dan’s Crypt could generate thousands of these entries before the first few frames and turning the camera at 4× still exposed slow frames.

## Change

Decode regions and submit them directly to the Wasm cache. Execute uncompiled or unsupported instructions through the existing interpreter, including when the host cannot allocate the shared memory. The explicit Wasm mode uses this path for both guest threads and callbacks. Code requests keep the original guest instruction words so the existing cache invalidation can retract the affected Wasm entries.

An initial replay stalled after restoring a JavaScript savestate. The JavaScript recompiler had recorded the current PC at the block boundary and left the next PC stale. Reconstruct the next PC at sequential dispatch boundaries and preserve it when resuming an actual delay slot. The fallback can yield after the branch and resume at its syscall. PPSSPP updates PC before calling the HLE handler, and Jpcsp explicitly distinguishes syscalls in a delay slot. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L221-L250) · [Jpcsp instruction](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/Instructions.java#L601-L629)

## Camera replay

- Replayed the same 455 guest vblanks from the JavaScript savestate in Chrome with WebGPU at 4× and fast-forward disabled. The previous Wasm mode took 8.64 s cold, generated 5,584 JavaScript region entries and took 408 ms and 331 ms to deliver the first two vblanks. Independent Wasm dispatch took 8.32 s cold with zero JavaScript region entries, and the first two vblanks took 234 ms and 188 ms. The two runs delivered 456 frames each.
- After a second restore, the previous Wasm mode took 7.64 s. The independent dispatcher took 7.81 s. Its two slowest 60-vblank windows took 1.107 and 1.112 s, about 54 FPS. The later windows ran near 60 FPS. Both runs delivered 455 frames. The camera replay still shows a warm slowdown.
- A separate warm run sampled 819,360 interpreter handoffs. Most sampled PCs began a `JR` and `SYSCALL` pair. A dedicated interpreter shortcut for those imports gave overlapping times over alternating runs. Reusing the clock getter through the compiled-cycle path also gave overlapping frame times. Both trials were discarded.

## Verification

The original dispatcher failed the new zero-JavaScript-region assertion. The regressions cover native execution followed by an unsupported instruction, loading an old sequential PC, invalidating a compiled Wasm region, callbacks without a shared allocation and a timer yielding before a syscall in a jump delay slot.

The build, 1,120 unit tests and 12 web server checks passed. Eleven selected PSP fixtures passed with `--wasm`, including cache maintenance, load-linked/store-conditional, branch hazards, scheduling and callbacks. Five of those also passed with the interpreter.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
