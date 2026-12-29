# Expand packed VFPU halfwords inside Wasm

## Problem

Driver 76 used the JavaScript VFPU helper for about 68,860 `VUS2I` instructions over 240 measured vblanks after restoring its driving checkpoint. The compiled instruction stream already contained the call sites. `VS2I` emitted native operations in shared memory on the single and pair forms.

## Change

Use the same Wasm expansion for signed and unsigned halfwords in both shared and headless memory. The unsigned result places the halfword 15 bits from the bottom. The signed result shifts by 16 bits. All source lanes are latched before writing, including the extra lanes of wide encodings that expand only the first two words. Inherited VFPU prefixes continue through the shared prefix-aware implementation. [PPSSPP unpack operations](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp#L990) · [Jpcsp unpack operations](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2329)

## Verification

- The new regression first failed on a host helper call. It now matches the interpreter's register bits and source latch for every encoded width, signed and unsigned, with aliased registers and with inherited source prefixes. All 158 Wasm unit cases passed. The PSP conversion, unpack prefix, control prefix and prefix consumption fixtures passed on Wasm and the interpreter.
- A linked Node test ran 800,000 unsigned pair expansions and matched the output registers and loop count. The control median was about 30.7 ms and the revised medians were 2.47–2.49 ms. Both first compilations took about 4.6 ms.
- Replayed Driver 76 at 4× with xBRZ on muted headless Chrome. The unprefixed unsigned helper count fell to zero in both repeats. Warm wall times were 4.14–4.16 s against 4.01–4.13 s in the controls. Both variants presented 239 frames over 240 measured vblanks and generated zero JavaScript regions. The replay shows native coverage with comparable wall times. Driver 76 remains in the slow category.
- A dispatcher prototype tried returning to compiled code sooner when the interpreter crossed an installed entry. The probe counted about 2,600 such steps in a warm replay. Guarding only branches and guarding each step both gave overlapping times and were left out.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
