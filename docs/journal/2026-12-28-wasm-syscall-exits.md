# Exit Wasm blocks directly to PSP syscalls

## Problem

Warm Dan’s Crypt replays still spent time dispatching PSP import stubs through the interpreter. In earlier samples, the two busiest fallback PCs each began a `JR` followed by a `SYSCALL`. Retrying the whole pair through the interpreter cost time even after the surrounding Wasm blocks were ready.

## Change

Emit a direct exit from a Wasm block for `SYSCALL` and for `JR` with a `SYSCALL` delay slot. Publish the aligned return PC and live CPU registers before calling the shared HLE dispatcher. Charge compiled instructions preceding the call and charge the syscall instruction after HLE returns. A timer budget that ends before the delay slot still prevents the compiled pair from running. PPSSPP similarly publishes the jump target before HLE and charges the syscall separately on return. [PPSSPP register jump](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/IR/IRCompBranch.cpp#L398-L426) · [PPSSPP syscall timing](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/IR/IRCompBranch.cpp#L481-L510)

## Verification

- In alternating Chrome runs at 4×, the same warm 455-vblank replay took 7.694–7.697 s before and 7.580–7.582 s after the change. The two slowest 60-vblank windows previously took about 1.05 s each. With direct syscall exits the opening windows took about a second. Each warm run presented 455 frames.
- Cold replays took 8.150–8.189 s before and 8.071–8.078 s after. The first two vblanks still took roughly 400 ms in total. This change improves the warm route, with compilation stutter remaining after a cold restore.
- In a separate alternating comparison against the JavaScript dynarec at the same 4× settings, the warm route took 7.698–7.715 s in JavaScript and 7.583–7.649 s in Wasm. Cold runs took 8.608–8.621 s in JavaScript and 8.026–8.109 s in Wasm. The longest of the first two cold frames was 370–385 ms in JavaScript and 195–203 ms in Wasm. The Wasm runs generated zero JavaScript regions.
- The regression checks native entry and return PCs for both syscall forms, register visibility to HLE, cycle counts, and the budget that stops a paired jump before it can invoke HLE.
- The native-exit regression failed before the change. The final build passed 1,127 unit tests, 12 web server checks, six selected PSP fixtures in Wasm mode and three in interpreter mode.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
