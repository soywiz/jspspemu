# Inline VFPU packed byte conversions in WebAssembly

## Problem

Spider-Man 3 still runs below full speed at 4× in the saved combat scene. The [geometry upload comparison](2026-12-28-spider-man-direct-geometry-upload.md) found no sustained improvement by bypassing CPU staging. A separate import trace over vblanks 8818–8944 at 4× counted 555,378 `vc2i.s`, 415,776 `vi2c.q`, 41,982 `vi2uc.q`, and 37,075 `vuc2i.s` calls from Wasm into JavaScript. All four forms ran with clear prefixes in this window.

## Change

Emit integer WebAssembly operations for the four unprefixed forms. Unpacking latches the original word before overlapping writes. Packing reads all operands before writing its scalar result. Linked blocks still check for inherited prefixes and use the existing helper when one is active. The helper also covers other operand widths. Checked the bit layout and expansion against the [PPSSPP interpreter at 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L951), [Jpcsp at 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2316) and the PSP conversion fixture.

## Verification

- The regression fails on the original code because all five conversions reach the host helper. The optimized code calls it only for invalid swizzles and verifies the same register bits, latch, prefix state and return address. It covers in-place conversion and a conversion in a branch delay slot.
- A second import trace over the same combat window recorded zero JavaScript calls for these four operations, down from 1,050,211.
- In an isolated Node.js 25.8.0 test, a warmed 60-operation block of alternating signed and unsigned conversions executed 100,000 times per sample. With two processes per build and five samples per process, the median fell from 219 ms to 57 ms. The test verifies the final registers and return address.
- Across two balanced Chromium comparisons of the same 126-vblank combat window, the cold median fell from 3205 to 3175 ms. The warm median moved from 2969 to 2987 ms. The timings overlap, so the isolated CPU gain did not produce a repeatable scene-wide gain. All 14 captures with matching presentation counts were byte-identical. Two runs presented fewer frames and were excluded.
- The production build, 935 unit tests and 12 local server tests passed. All 33 enabled PSP VFPU fixtures passed on the Wasm, JavaScript and interpreter backends. They include packed conversion, prefix consumption, invalid source replay and prefix branches.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
