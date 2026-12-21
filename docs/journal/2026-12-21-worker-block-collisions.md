# Recover compiled CPU blocks displaced by a dispatch table collision

## Problem

The Spanish edition of Up slowed down in the opening canyon at 4×. The GE worker was idle for 1,336 of 1,699 profile samples. On the CPU, dispatch and register copies were expensive. A read of the table found 0x08822b24 occupying the slot for 0x08c22b24. The displaced PC accounted for 333,691 exits in 1.82 seconds. Both blocks were still listed as compiled, so subsequent requests kept falling back to JavaScript. Loading a slot from a fresh page changed the order of compilation and moved most misses to 0x08c55800.

## Change

Keep displaced Wasm function references by full PC. Promote one on a dispatch miss and retain the current occupant. Split compilation batches when two element segments would initialize the same table index. Invalidation removes both active and displaced copies for the affected region. The direct table lookup and full PC guard inside Wasm remain in use.

Changing the hash would move these conflicts around. Of 89,023 block addresses, the current mapping had 710 collisions. Two multiplicative hashes tried offline produced 2,873 and 1,715. The overflow map only retained 384 extra entries for 58,053 owners in the cold load. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/IR/IRJit.cpp#L828-L845) checks the original address within a page and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/compiler/RuntimeContext.java#L1071-L1095) looks up blocks by masked address. The table promotion is specific to our worker.

## Verification

- The new test in `test/cpu/cpu_wasmTest.ts` failed on the first return to the displaced PC. It now checks both directions, invalidation of displaced code, recompilation with a changed delay slot and lookup after the primary entry is cleared.
- Build, 500 unit tests, both server checks and 47 CPU cases each on JavaScript, the interpreter and the experimental Wasm backend passed.
- In Chrome with both workers at 1920 × 1088, fresh page loads of slot 3 averaged 56.86 and 59.87 FPS over 8.3 seconds before and after the change. The new run advanced the PSP clock 8.308 seconds in 8.307 seconds. Separate 1.4-second probes counted 174,118 and 43,229 table misses. The same 6.5-second forward input from the entrance averaged 52.92 FPS on first play and 58.44 after loading slot 2 with the new cache. The moving runs differ in warm-up and distance travelled.
- Switched to Russell, jumped, reached the butterfly dialogue and saved in slot 4.

Two active blocks sharing an index can still alternate. The sample had 2,226 promotions in two seconds. A title that does this on every iteration may need a different dispatcher. No table expansion or game-specific settings were added.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
