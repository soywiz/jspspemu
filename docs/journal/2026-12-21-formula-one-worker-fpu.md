# Formula One 06 — keep compiled CPU blocks with FPU exceptions enabled

## Problem

The first Catalunya start reached about 25 FPS, but the same race after a restore dropped to 22–23. The GPU profile was idle for 1,257 of 1,825 samples. No synchronous framebuffer reads occurred. CPU samples concentrated on cycle checks and individual VFPU helpers. The worker attempted 6,741,351 compiled dispatches over 8.1 seconds and executed none, despite matching cache entries, fast precision and coherent RAM. FCR31 was 0x1e0c with exception enables set. This excluded even integer code.

## Change

The [earlier rounding fix](./2026-12-20-revelations-directed-rounding.md) already routed individual ADD.S, SUB.S, MUL.S and DIV.S operations through the same helpers as the JS dynarec. Sample the full `fastScalar` predicate on entry so flush-to-zero and enabled exceptions get the same treatment. The control register write CTC1 ends a block. Linked blocks and their delay slots therefore share that decision. Keep the existing guards for accurate precision, RAM coherence, delay slots and pending hazards.

[PPSSPP handles FCR31 changes at CTC1](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/IR/IRCompFPU.cpp#L237-L247) and [Jpcsp checks flush and rounding on the result](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L140-L161). The worker uses the existing emulated flags. This does not add exception handling beyond the JS implementation.

## Verification

- The two regression cases failed at block entry before the change. They reuse compiled instructions across different controls and compare result bits, PC and FCR31 with JS, including a negative subnormal product and division by zero in a delay slot.
- Build, 502 unit and two server tests passed. All 55 targeted PSP instruction tests passed in each of JS, interpreter and Wasm runs.
- The 4× browser test restored slot 3, waited 5.75 seconds and held Cross for 8.1 seconds. With block counters enabled, 184 frames became 201. The linked table ran 1,220,433 times for 418,381,462 cycles. Without the dispatch counter the pair went from 187 frames in 8.110 seconds to 199 in 8.108 (23.06 to 24.54 FPS). The active audio channel filled 422 consecutive callbacks on the repeat.

## Play check and limits

In UCES00238 I created Jugador Uno with the second driver head. A new player read the 133,120-byte PROFILE.BIN and opened the race menu. The animated car looped and Quick Race loaded Catalunya. I checked acceleration from 22nd place, steering, the pause menu and reverse after leaving the road. Reloaded the starting grid and drove the straight at 250 km/h with 227 frames over 9.302 seconds. The active channel filled 516 callbacks without drops. Another 8.1-second interval in the gravel yielded 203 presentations with the lap clock advancing from 23.9 to 32.1, including screenshot overhead.

The game requested 125 buffer swaps over 5.006 seconds in a stable window, spaced by two or three vblanks. The roughly 25 FPS here matches its requests. Moved the disc from `ingame` to `perfect` for the tested route. Frame times still vary. Later races, hardware exception traps and every combination of FCR31 controls remain outside this check.

## Screenshots

Slot 3 at 4× from the same cockpit, after 8.1 seconds with the accelerator held and dispatch counting enabled. The car travels farther on the second run. Host input timing and the changing frame cadence can affect the line against the wall.

![Before, Formula One 06 Renault on the Catalunya straight at 4×](./images/2026-12-21-formula-one-worker-fpu/before.png)

![After, Formula One 06 Renault on the Catalunya straight at 4×](./images/2026-12-21-formula-one-worker-fpu/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
