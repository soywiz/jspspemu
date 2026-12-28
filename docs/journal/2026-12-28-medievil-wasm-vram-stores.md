# Keep sequential VRAM word stores in compiled worker blocks

## Problem

After the [native depth pass](2026-12-28-medievil-native-depth-pass.md), movement in Dan’s Crypt spent much of the remaining CPU time sending word stores from Wasm to the JavaScript memory bus. Sampling the store PCs found two especially hot loops that write one list word per iteration. Arithmetic and branches separate these stores, so grouping only neighboring store instructions would miss them.

## Change

Place the GE’s existing page ownership flags in shared Wasm memory when both workers use that allocation. The worker dynarec keeps first-bank word stores in Wasm when they start or extend a contiguous span and the current page is free. Read the live flag atomically before every word. Device addresses, translated banks, GE-owned pages and discontinuities use the existing bus. Publish the exact completed span before a bus call can consume it and before yielding from Wasm. Keep flags and the span outside persistent PSP state.

PPSSPP’s ARM64 IR backend emits native word stores directly. Jpcsp can write through its backing integer array or use the bus. The browser path preserves the ownership check required by JSPspEmu’s separate GE worker. [PPSSPP v2.0.2 store emission](https://github.com/hrydgard/ppsspp/blob/v2.0.2/Core/MIPS/ARM64/Arm64IRCompLoadStore.cpp#L464-L515) · [Jpcsp write path](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/compiler/CompilerContext.java#L2988-L3039)

## Verification

- Compared Chrome runs from the isolated crypt save at 4× with both workers and the JavaScript dynarec. In alternating uncapped runs, 455 presentations took 7.651–7.951 s with the direct store path disabled and 6.765–6.803 s with it enabled (57.2–59.5 and 66.9–67.3 FPS). A separate experiment that specialized only the JavaScript import gave overlapping times and was discarded.
- In paired cold runs at normal speed the same route went from 55.1 to 56.9 presented FPS. Three warm replays with the new path averaged 58.8–59.2 FPS. The first two 60-vblank windows were still slow, while the next five stayed near 60 FPS. This covers the doorway and rooms on the replay route. MediEvil remains in the slow tier.
- The worker regression makes the GE claim the same page between stores. It checks the dirty span before the bus callback, the exact fallback addresses and float bits, and the fallback after the handler is detached.
- The regression failed with the direct store path disabled. The final build passed 1,092 unit tests and 12 web-server checks. The load/store, branch delay slot, FPU, mirrored VRAM transfer and depth precision PSP fixtures passed with both the interpreter and the experimental Wasm backend. Chrome loaded the isolated crypt save at 4× through the regular worker bundles without page errors.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
