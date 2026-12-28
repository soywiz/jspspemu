# Keep VFPU random instructions inside Wasm blocks in Resistance

## Problem

The Rotterdam firefight in Resistance: Retribution (UCES01184) presented about 24 FPS at 4×. Enabling turbo left it at about the same speed. The CPU profile sampled repeated interpreter dispatch and VFPU arithmetic while the GE worker was idle for much of the recording. A separate 120-vblank trace found 414,400 interpreted entries at four `vrnds` PCs. The most frequent entries were followed by floating-point random draws, multiplies and selections. The trace also identified less frequent uncompiled `vlog2` and `vasin` sites.

## Change

Lower `vrnds`, `vrndi`, `vrndf1`, `vrndf2`, `vexp2`, `vlog2` and `vasin` through the Wasm block compiler's existing vector import. The import uses the emulator's exact VFPU operations and consumes prefixes in place. The surrounding native block retains control, including through the return delay slot. The PSP random state remains in the guest's RCX control registers. PPSSPP's code and the PSP fixture establish backwards lane order and the destination prefix on the final lane. [PPSSPP VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp#L1555-L1587)

## Verification

- The focused regression fails on the previous emitter and passes with the fix. It checks every VFPU data and control register against the interpreter, including a prefixed seed, a masked random draw, the three math instructions, the return delay slot and charged guest cycles.
- Replayed slot 4 in isolated Chrome at 4× with xBRZ textures. Each sample used the same trigger sequence and counted 117 presentations over 120 guest vblanks. At normal speed, the warmed replay moved from 21.0 to 35.8 presented FPS. In turbo, it moved from 22.8 to 36.4 FPS. The first runs after launch took 6.09–6.44 s before and 4.08–4.09 s after. Both variants recorded zero JavaScript regions. The longest cold interval remained about 0.38 s in this sample.
- The profile and operand traces ran separately from the timing comparison. The compiler worker in each comparison used the same revision of the emitter as its CPU worker. Resistance remains in the slow tier.
- The production build, 1,152 unit tests and 12 serving tests passed with this change and direct-call prefetch enabled. Fourteen selected PSP fixtures passed on both Wasm and the interpreter, including `cpu/vfpu/vrnd`.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
