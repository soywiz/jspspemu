# Convert signed vector lanes in worker blocks

## Problem

After [guarding linked prefixes](2026-12-23-medievil-linked-vfpu-prefixes.md), a 43-frame trace of MediEvil Resurrection recorded 141,516 unscaled VI2F calls for each of the pair, triple and quad forms. VF2IZ and shifted conversions also returned to JavaScript.

## Change and investigation

Emit VI2F and all four VF2I rounding modes when the prefixes are clear. Apply a power-of-two scale, preserve inputs through the last lane, flush subnormal floats before rounding and saturate the integer result. PPSSPP's Comp_Vi2f and Comp_Vf2i in IRCompVFPU.cpp (ee224a78aaec) check overlaps and masks. Jpcsp's VfpuState.java (00ac4d6daedd) uses ties to even and INT_MAX for NaNs. Wasm's signed saturating conversion would yield zero for NaN, so select INT_MAX from the original bits in that case.

The first focused run of generated code trapped at an unreachable opcode. The emitter used an unsigned less-or-equal comparison missing from the opcode enum. Defining it fixed all three affected blocks.

## Checks and limits

- The regression initially used eight helper calls. Now only the masked conversion calls the helper. Checked infinities, NaN, overflow, subnormals, tie rounding, scale 31 and a delay-slot write overlapping the second input.
- Compared 256 generated blocks for eight input settings using all five operations and mixed prefix writes and branches. PC, vector words, controls and source latch agreed across 2,048 runs. Repeated the 2,048 mixed arithmetic runs after sharing the store code.
- A 30,000-iteration loop with 48 conversions had median times of 58.35 ms via helpers and 2.98 ms inline in seven runs per version. The browser trace after the change counted 25 conversion calls in 46 presentations.
- In Chrome with both workers, 4× and xBRZ, holding forward from slot 4 for 6.5 seconds yielded 254 presentations cold and 279 in 7.088 seconds warm (39.4 FPS). The previous warm run was 38.5 FPS. Individual passes vary. The game remains in slow.
- Build passed. Each of the default, interpreter and Wasm runs passed 636 unit checks, 12 web checks and 33 VFPU PSP autotests.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
