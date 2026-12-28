# Run JR syscall stubs without generating JavaScript

## Investigation

The [combat profile](2026-12-28-spider-man-wasm-dispatch.md) sampled about 105 ms in generated JavaScript function construction. [Earlier tracing](2026-12-28-spider-man-interrupt-syscalls.md) found about 661,000 calls across two hot import stubs in the same replay. Both stubs used a register jump with a syscall in its delay slot.

## Change

The JavaScript dynarec recognizes the existing two-instruction stub before constructing its syntax tree. Each cached entry captures the source register and syscall ID in a callable. It checks the guest timer before changing the PC, aligns the jump target, clears the pending jump and calls the usual syscall path. The instruction cache continues to track the region's original words and replaces the callable when those words are invalidated.

## Verification

- The regression counted three JavaScript compilations before the change, one stub for each of registers zero, eight, and thirty-one. It expects no compilation while still checking the return PC, the syscall's observed PC, and the cleared pending jump. The existing due-timer test exercises the same path and checks guest cycle accounting and syscall register clobbering.
- The first Chromium comparison used the European combat save at 4× and xBRZ, replaying vblanks 8818 through 8944 twice with each of two launches per path. The first-load median fell from 2,825 to 2,784 ms and the second-load median fell from 2,599 to 2,528 ms. All eight captures matched, with 378 enqueues and 156 presentations each.
- A second browser run used an intermediate implementation with the GPR accessor. One control launch submitted fewer lists on both loads. In the matched windows, the second-load median increased from 2,523 to 2,540 ms, so the first combat result was not reproduced.
- On arm64 Node.js 25.8.0 with V8 14.1, the final implementation constructed 600 distinct stubs in 0.68–0.69 ms across three independent launch medians. The same three control medians were 7.97–8.59 ms. Calling a warmed stub 600,000 times took 4.75–4.84 ms on the candidate and 4.76–6.15 ms on the control. This synthetic test measures function construction separately from steady-state execution.
- In the final browser comparison, the first-load median fell from 2,817 to 2,763 ms, and the second-load median fell from 2,568 to 2,519 ms. The latter is about 1.9% lower elapsed time. All ten included captures were byte-identical with 378 enqueues and 156 presentations. The two samples from one candidate launch produced fewer enqueues and presentations, so they were excluded. The scene still runs slower than the original rate.
- The web build passed. Both dynarec and interpreter passed 1,022 unit checks, 12 serving checks, and 12 selected PSP cache, interrupt, callback, timer, scheduling, and GE fixtures.
- After fast-forwarding the separate HLE inventory change, all 1,023 unit checks and 12 serving checks passed again.
- With the final SystemCtrl trampoline update, the web build, 1,025 unit checks, and 12 serving checks passed.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
