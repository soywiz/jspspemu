# Read VFPU target swizzles directly for quad arithmetic

## Problem

The [earlier register transfer change](2026-12-20-medievil-quad-transfers.md) left frequent prefix transforms in Dan's Crypt. In five diagnostic intervals I counted about 173,000 quad additions or subtractions per second selecting W four times and 73,000 multiplies selecting X four times. Timing runs used a separate build without those counters.

## Change and checks

In Fast mode the add, subtract and multiply loops can select any of the four T registers with the eight swizzle bits. All inputs are read before any overlapping output is written. Keep the general path for modified operands, prefixed scalars and shorter vectors where selectors can be out of range. Checked the source snapshot and modifier order against PPSSPP's `ApplyPrefixST` (cde820ca) and Jpcsp's `loadVt` and `doVMUL` (00ac4d6d).

The new regression first detected the extra T transform. It compares all 256 permutations and broadcasts for each of the three operations against Accurate mode with an in-place target, signed zero, a subnormal and infinities. It also checks abs, constants, negation and prefix consumption.

## Measurements and limits

Restored isolated slot 4 at 2× and used no input. Compared to `36c0ea0b`, guest seconds 641–647 improved from 30.19 to 30.71 FPS. Seconds 648–658 improved from 31.19 to 31.57 FPS (52.65% speed). An earlier prototype measured 31.73 FPS. All 14 frame checksums from presentation 3 through 600 matched. The improvement is small compared with the cost of waiting for the GE.

I also tried emitting VMOV, VZERO and VONE directly in linked Wasm blocks after an earlier vector instruction consumed the prefixes. The temporary build copied the four source latch words on entry and exit. It matched all 14 frames and measured 31.00 and 31.83 FPS. I dropped this experiment because the difference was less than 1%, with extra per-dispatch copies and new prefix tracking to maintain.

The build, server checks, 335 unit tests and 41 PSP CPU cases passed on the default backend, interpreter and Wasm runs. Crossing the doorway was slower than standing still. The instrumented version briefly showed 19 FPS and the production build showed 21, recovering to 32 in the corridor and 30 while attacking in the next room. MediEvil remains in the slow folder.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
