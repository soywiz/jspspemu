# Emit fast VFPU arithmetic in the JavaScript dynarec

## Investigation

The [Rotterdam replay](./2026-12-27-resistance-javascript-vfpu-move.md) frequently falls back from linked worker blocks to JavaScript. Unprefixed scalar multiplication, triple addition and multiplication with a broadcast T prefix were common in the guest region at 0x08cd4738. The replay still ran well below full emulation speed after inlining vector moves.

## Change

Compile VADD, VSUB, VMUL and VSCL directly in fast mode for known register selections, including a pure swizzle and a destination write mask. Read each used floating-point register once, flush signed input and result denormals, and calculate every result before writing the destination. An unordered result goes to the existing helper to preserve PSP NaN bits and signs. Unknown prefixes are checked at execution time. Saturation, invalid short selectors and prefixes that modify operand values use the existing helper. Accurate mode keeps that path as well.

## Verification

- The new [regression](../../test/cpu/cpu_dynarecTest.ts) failed with four helper calls on ordinary operands before the change. It now compares the complete register file with the interpreter after scalar underflow at the rounding boundary, a negative NaN, inherited prefixes, overlapping triples, a D mask and mixed scalar-vector multiplication. It also checks the runtime accurate setting.
- The production build, 676 unit tests, 12 serving tests and 33 PSP VFPU cases on each of the interpreter, JavaScript and Wasm passed.
- Used the same slot 4, trigger sequence and 4×/xBRZ settings in Chrome. Three five-second runs after cold launch measured 17.8, 22.4 and 23.0 FPS before and 18.0, 24.8 and 25.2 FPS after. The mean of the two warm trials improved from 22.7 to 25.0 FPS and guest speed rose from 38.2 to 41.9 percent.
- With the weight of an individual sample capped at 3 ms, the addition/subtraction helper dropped from 267 to 138 ms and multiplication from 162 to 73 ms across comparable CPU profiles. Source scratch reads and other VFPU operations remain prominent. The ISO remains classified as slow.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
