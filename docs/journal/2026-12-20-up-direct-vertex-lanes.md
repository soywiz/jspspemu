# Read vertex components directly for fast moves and conversions

## Problem

After [grouping homogeneous dots](2026-12-20-up-homogeneous-dots.md), the CPU still copied four lanes into a temporary array on every move, integer conversion and packed color. The two frequent vertex loops in Up use these instructions in succession.

## Change and investigation

- Reuse the VFPU source latch for unprefixed VMOV and VS2I. A later invalid lane on unpack still sees the previous move's input. Read all four words before a byte or color pack writes any overlapping destination.
- For VI2F.Q with only a source permutation, read the selected signed registers before dividing by the power of two. Consume prefixes as before. Keep constants, negation, destination masking and saturation on the existing path.
- Compared [PPSSPP Int_Vi2x](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/InterpreterVFPU.cpp#L1055) and [Jpcsp doVI2UC and doVI2C](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2359-L2401). Both clamp negative unsigned inputs and take the high byte for signed values.
- The standalone move experiment in [MediEvil](2026-12-20-medievil-vertex-blocks.md) had shown no gain. With linked color operations and grouped dots in Up, the move and byte pack alone measured 58.19 FPS warm. Adding conversion and color paths reached 58.88 in the prototype.

## Verification

The new test failed on the old VMOV scratch read. It now covers transposed overlap, signed and unsigned byte extraction, preserved NaN bits, both packed words, invalid lane replay and masked moves. Another test compares all 256 in-place VI2F.Q swizzles and prefix registers with accurate mode. Five separately captured presentations (3, 10, 32, 55, 155) matched the [original tutorial scene](2026-12-20-up-linked-colors.md) pixel for pixel.

At 2× from isolated slot 5 without input, guest seconds 274–283 improved from 52.88 to 56.01 FPS. Seconds 284–293 improved from 55.86 to 58.99 FPS (98.41% guest speed). Across the three CPU changes the original readings were 45.50 and 47.67 FPS respectively.

The build, server checks, 329 unit tests and 41 PSP FPU and VFPU cases passed on JavaScript, the interpreter and WebAssembly. In the ordinary player I switched characters, jumped to the higher path, collected the butterfly and pushed the stone into the gap. The display briefly showed 45 FPS entering the cutscene and recovered to 60. After the cutscene the samples were 57–60 FPS. The initial restore also had a cold interval while tests were running.

Moved the Spanish copy from the slow folder to ingame after these checks. This covers the opening area at 2× and does not guarantee 60 FPS throughout the game.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
