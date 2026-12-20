# Avoid temporary vectors for unprefixed VMIN and VMAX

## Problem

After keeping the depth texture resident and removing the line overlay, Dead or Alive Paradise still ran at roughly 26 FPS in the second conversation. The CPU profile concentrated around `0x08a24780`. In the first five reporting intervals I counted about 745,000 triple and 185,000 quad min/max operations per second. None of these used prefixes.

## Investigation and change

Both operands went through array mapping and prefix transforms on every call, even for an identity transform. JavaScript Math.min and Math.max would lose information on NaN payloads and ties. Jpcsp uses Java arithmetic in `VfpuState.java` (00ac4d6d). PPSSPP's `Int_Vminmax` in `InterpreterVFPU.cpp` (cde820ca) compares ordered values and selects an original operand.

In fast mode, read the register bits directly, reuse our comparison keys and select T on ties. Stage all results in existing scratch space before writing the destination because rows and columns can overlap. Prefix handling and accurate mode retain the general path.

## Verification and limits

- The new test caught a redundant transform before the change. It covers all four widths, overlapping registers, signed zero, subnormals, NaN bits, swizzles, masking and prefix consumption. The build, 333 unit tests and 41 PSP CPU, FPU and VFPU cases passed under JavaScript, the interpreter and WebAssembly.
- Replayed isolated slot 3 without input at 2× against `a28c6f33`. Guest seconds 133–145 improved from 26.06 to 29.65 FPS (86.97% to 98.95% speed). Seconds 145–153 went from 27.70 to 29.94 FPS. All 14 frame checksums sampled between presentations 3 and 600 matched.
- The production build reached the map and sports shop at 30 FPS. The measurements cover dialogue, not a match. Games using VFPU prefixes will see less benefit.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
