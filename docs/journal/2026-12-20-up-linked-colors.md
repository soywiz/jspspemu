# Keep Up's color conversions inside compiled worker blocks

## Problem

The opening field of Disney•Pixar Up (Spain) still spent about 940 ms per second on the main PSP thread. Draw waits took about 8 ms per second. The two most frequent exits from linked worker blocks stopped at VI2C about 222,000 times per second. Another 26,000 exits occurred at conditional moves.

## Investigation and change

A direct register experiment for VMOV and byte packing improved the first interval from 45.50 to 46.81 FPS. Grouping VHDP calls only in generated JavaScript gave 46.77 FPS and changing scalar memory accesses and comparisons gave 46.81. The default JavaScript worker also runs linked Wasm blocks, so those experiments missed their most important exits. The separate experimental Wasm backend could not see the JavaScript slot. I kept its slots independent.

Added signed and unsigned byte packing, VF2IN, VIDT, both conditional moves and all three 16-bit pixel conversions to the linked path. The interpreter, generated JavaScript and linked blocks now share color conversion. All four source lanes are read before any destination write. The old code skipped the source swizzle and destination mask. Checked [PPSSPP Int_ColorConv](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/InterpreterVFPU.cpp#L1144-L1199), [Jpcsp doVT4444](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2811-L2839) and the PSP colors fixture.

## Verification

The interpreter originally returned 786439 instead of 0x7531fdb9 for a reversed, masked conversion. The linked test could not enter its first instruction. Both now pass, including the comparison of the full VFPU and prefix state after an overlapping conversion in a delay slot. Build, server checks, 326 unit tests and 41 PSP FPU and VFPU cases passed on JavaScript, the interpreter and WebAssembly.

At 2× from isolated slot 5 without input, guest seconds 274–283 averaged 45.50 FPS before and 51.74 FPS after. Seconds 284–293 averaged 47.67 and 54.11 FPS. Separate instrumented runs showed zero exits at the sampled byte packs and moves. Presentations 3, 10, 32, 55 and 155 matched pixel for pixel. These captures of presentation 3 check for regressions in the ordinary scene. The masked conversion is exercised by the synthetic test.

| Before | After |
| --- | --- |
| ![Carl and Russell by the first stone steps at the character switch prompt](images/2026-12-20-up-linked-colors/before.png) | ![The same rocks, characters and HUD after linking the color conversions](images/2026-12-20-up-linked-colors/after.png) |

In the ordinary player the counter showed 43, 47, 52 and 55 FPS while moving and switching characters. The tutorial is still below the 60 FPS target. Later levels and unusual prefix combinations need further testing.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
