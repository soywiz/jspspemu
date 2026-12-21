# Link the remaining packed VFPU conversions

## Problem

The next frequent exit from a linked block in Spider-Man 3 was a VC2I at 0x0892cde0. A probe recorded 25,506 returns from the same branch to that address over 34 vblanks in the opening fight. The ordinary dynarec supported the conversions, while the worker emitter stopped on six members of the group.

## Change

In `src/core/cpu/cpu_wasm_blocks.ts`, dispatch the two half conversions and all eight byte and halfword forms through the packed conversion operation bits. This is the same decode used by `cpu_codegen.ts` and the interpreter. The existing helper owns source latching, signedness, saturation, masks and overlapping registers. The opcode split follows the VFPU table in PPSSPP cde820c and the PSP prefix and conversion fixtures. No change to arithmetic or the accurate path.

## Checks and limitations

- My first test encoded the wrong opcode group and failed to decode. With the correct VC2I.S the JS reference completed, while the shared worker returned false. The new `test/cpu/cpu_wasmTest.ts` case now checks a single run through the return, high bytes of both signs, a masked half result and all 128 lanes against JS.
- The build, 485 unit tests, both player checks and 33 PSP VFPU tests per backend (JS, interpreter and Wasm) passed.
- The VC2I exit was absent from the twelve most frequent pairs after the change. Successful dispatcher calls fell from 299,563 over 34 vblanks to 252,040 over 35. Slot 2 at 4× presented 97 and 98 frames in 5.101 s respectively. The difference is within normal variation. Transitions into the shared vector math helpers remain, as do calls to guest interrupt routines.

## Screenshots

Same first fight and slot 2 at 4×. The enemy continues to move.

![Before, Spider-Man 3 after the quick attack in the first fight](./images/2026-12-21-spider-man-packed-vertices/before.png)

![After, Spider-Man 3 after the quick attack in the first fight](./images/2026-12-21-spider-man-packed-vertices/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
