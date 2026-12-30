# Reuse straight-line Wasm code at a later entry point

## Change

The compiler worker receives ordered entry addresses for each guest region. When an earlier entry reaches the next entry in sequential execution, emit a fallthrough to that address instead of compiling the suffix twice. The existing linker can call the next block directly when it is in the same module. Otherwise the ordinary Wasm dispatcher resolves the address. Delay slots and multi-instruction operations still have access to the full instruction array.

The shorter block can use the remaining guest cycle budget up to the join. The regression branches into a shared suffix and also reaches it by fallthrough. It verifies both paths, the destination PC after exactly ten guest cycles, the final register value and the accumulated clock. Before the fix, the two-instruction branch ran and the oversized fallthrough block refused the remaining budget.

## Verification

Restored the European Juiced 2 introduction at guest vblank 4,502 at 4× with WebGPU, xBRZ, dedicated Wasm, separate GE and compiler workers, and post-processing off. The headless WebKit control emitted 4.20 MB of Wasm in 209 ms during the first 140-vblank replay. The two prototype replays emitted 3.86–3.87 MB in 197–201 ms. The production build emitted 3.87 MB in 204 ms. Its first 140-vblank replay screenshot matched the control pixel for pixel in the game area. The prototype and production runs all used the dedicated compiler and generated zero JavaScript regions. Warm frame rates were close to 30 FPS throughout, with graphics waits remaining the main cost of this scene.

Alternated the old and new compiler in headless WebKit over 240 guest vblanks from the WipEout Pure Vineta K grid at the same graphics settings. The first-restore maximum interval was 185–186 ms in the two controls and 174–178 ms with the change. The repeats reached 34.07–36.00 FPS in the controls and 35.52–36.40 FPS with the change. Both first replay images matched their paired controls exactly. All passes generated zero JavaScript regions and reported zero Wasm failures.

The focused CPU suite passed all 172 tests. The rebased revision passed the production build, all 1,660 unit cases and 14 local server cases. The six selected PSP integration cases for branch delay slots, instruction cache, FPU control, VFPU prefixes and thread scheduling passed using Wasm and the interpreter.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
