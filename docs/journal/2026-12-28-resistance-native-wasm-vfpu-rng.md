# Run unprefixed VFPU random instructions in Wasm

## Rotterdam firefight

Repeated Resistance: Retribution (UCES01184) from the same saved state and replayed the same trigger input for 180 vblanks. At 4× with WebGPU and xBRZ textures, the CPU issued 178 synchronous depth reads of two bytes. They took 630 ms in one warm run, including 482 ms at two adjacent addresses in the translated plane starting at 0x04088000. The GE spent 533 ms waiting for mapped depth snapshots and 73 ms resolving the reads. The snapshots already contain native-resolution depth. Changing the render scale from 4× to 1× reduced CPU read time from 569–857 ms to 197 ms across the instrumented runs. The 1× replay still presented 177 frames in 4.02 s.

PPSSPP enables a parallel software depth rasterizer for Resistance. Jpcsp has a depth readback path that writes the resulting 16-bit words to guest memory. JSPspEmu's software depth path currently handles bounded small surfaces with a narrow set of draw states. The sampled Resistance plane is 512 × 272 and received 39–409 depth draws per submission in this replay. The recorded draws had no final clear from which to answer the read directly. [PPSSPP compatibility configuration](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/assets/compat.ini#L1892-L1895) · [PPSSPP depth rasterizer setup](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/Common/DrawEngineCommon.cpp#L1727-L1743) · [Jpcsp depth readback](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L8059-L8068)

## Change

The CPU profile also showed frequent transfers to JavaScript for VRNDS and VRNDF1. Emit the unprefixed VRNDS seed directly and share one Wasm routine for VRNDI, VRNDF1 and VRNDF2. Use the same RCX control words in Wasm, the existing prefixed helpers and the interpreter while a thread borrows the worker's register views. Restore the thread's own array when the slice ends. The native routine follows the integer recurrence and lane order, including guest writes to RCX carry nibbles.

## Verification

- The new shared and unshared memory regressions fail on the baseline because unprefixed draws transfer to JavaScript. They compare raw vectors, control reads across a native draw, RCX state and the return delay slot with the interpreter. The existing prefixed sequence also passes.
- For 500,000 iterations on shared Wasm memory, seeding plus one scalar draw took 34.00–37.15 ms before and 5.34–7.20 ms after. Scalar draws alone took 18.44–18.87 ms before and 4.55–4.92 ms after. Quad draws went from 27.46–28.50 ms to 7.10–7.43 ms. The unshared path showed the same direction. Raw output and RCX bits matched.
- The production build, 1,158 unit tests, 12 serving tests and 12 selected PSP fixtures passed. The fixtures passed on both Wasm and the interpreter, including VRND, VFPU prefix control and branch delay slots.
- The production Chrome bundles restored the firefight with the emulator, GE and Wasm compiler workers active and no error dialog.
- In the 4× Chrome replay, both variants presented 177 frames per run and generated zero JavaScript regions. Across four warmed normal runs per variant, the ranges overlapped at 36.9–37.4 FPS before and 36.3–38.0 FPS after. Two warmed uncapped runs per variant stayed near 36 FPS. The longest cold interval varied from 378–400 ms before and 374–383 ms after across both experiments. These runs do not establish an overall speedup or a consistent reduction in stutter. Resistance remains in the slow tier.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
