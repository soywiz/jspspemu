# Keep VFPU synchronization inside linked CPU blocks

## Problem

The CPU worker in the Spider-Man 3 tutorial repeatedly returned from the Wasm block dispatcher at 0x089d5de0. Of 532,784 successful dispatcher entries in 25 vblanks, 204,141 followed the same entry and exit pair. A vector comparison was immediately followed by VSYNC and a read of CC. The instruction emitter stopped at VSYNC. Disabling the linked blocks during four 1.5 s windows yielded 25, 21, 26, 25 vblanks in on/off/off/on order. That did not suggest a useful global switch.

## Change and references

Treat the decoded VSYNC and VFLUSH forms like VNOP in `src/core/cpu/cpu_wasm_blocks.ts`. Vector results are available synchronously. Each instruction still counts against the block budget and separates the compare from the control register read by one PC. Preserve prefixes, including a pending source swizzle. The JavaScript and interpreter paths already do this.

This matches `cpu/vfpu/prefix_consume.expected`, PPSSPP cde820c (`Core/MIPS/InterpreterVFPU.cpp`, Int_Vflush for 0xffffxxxx) and Jpcsp 00ac4d6 (`Allegrex/Instructions.java`, VSYNC and VFLUSH). Other encodings are unchanged.

## Checks and limitations

- The new worker test in `test/cpu/cpu_wasmTest.ts` initially ran a truncated block with an insufficient budget. It now checks the full budget, elapsed guest cycles, both CC results and prefix retention. Build, 484 unit tests, two player checks and 33 VFPU PSP fixtures on each of JS, interpreter and Wasm passed.
- In the same room on a cold reload of slot 2, the dispatch probe counted 244,040 successful entries over 27 vblanks. The VSYNC exit dropped out of the twelve most frequent pairs. The two most frequent remaining destinations are syscall stubs.
- At 4×, the same enemy and camera gave 83 presents in 5.101 s before and 97 in 5.103 s after. Holding Triangle to land a heavy hit produced 95 in 5.111 s. The room still runs below full speed. Interrupt and syscall boundaries still require host dispatch.

## Screenshots

The first enemy at 4× when saving slot 2 and after reloading it on a fresh page. The players are animated.

![Before, Spider-Man 3 heavy attack tutorial at 4×](./images/2026-12-21-spider-man-vfpu-sync/before.png)

![After, Spider-Man 3 heavy attack tutorial at 4×](./images/2026-12-21-spider-man-vfpu-sync/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
