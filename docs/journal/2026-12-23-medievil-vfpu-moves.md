# Emit direct vector moves in the worker after prefix consumption

## Investigation

Recreated the opening of Dan's Crypt from a cold start of MediEvil Resurrection in an isolated Chrome profile. Saved slot 4 before the first door. The initial analog input was overwritten by browser polling. The 38.5 FPS sample showed Dan standing still. Subsequent runs held the analog sample for the entire input window and verified the next room.

- An idle trace showed 43 small depth reads taking 418 ms in 1.90 seconds. Mapping current color and depth directly on demand gave 77 and 78 presentations in two 2.4 s samples, versus 79 and 77 with the normal path. Dropped the temporary map. The wait still includes completion of the preceding GPU work.
- Another trace showed 669 ms waiting for VRAM and 322 ms waiting on stalls over 2.35 seconds. Turning off linked worker blocks lowered performance from 69 and 70 frames to 40 and 47 in alternating 2.1 s intervals. Kept the blocks and counted VFPU transfers to JavaScript. Unprefixed quad moves alone accounted for 571,550 calls in 24 frames.

## Change

The [worker block emitter](../../src/core/cpu/cpu_wasm_blocks.ts) starts with unknown prefixes at every entry. After known consumers it emits word copies for VMOV and constant stores for VZERO and VONE until another prefix write. Inherited prefixes, explicit prefixes and uncertain cases keep the JavaScript handlers. A branch delay slot can use knowledge from the same straight-line sequence.

The [thread register swap](../../src/core/cpu/cpu_core.ts) shares four extra scratch words for the VFPU source latch. A direct move reads all words before writing any destination, preserving overlap, raw NaN bits, signed zero and later unpack behavior. The 128-register view retains its original length. PPSSPP ee224a78 checks unknown prefixes and source overlap in Core/MIPS/IR/IRCompVFPU.cpp. Jpcsp 00ac4d6d uses integer lanes and consumes the T prefix in VfpuState.doVMOV.

## Verification and limits

- The [worker test](../../test/cpu/cpu_wasmTest.ts) failed with two move callbacks instead of one before the change. It covers entry and inline masks, aliasing, a delay slot, and an invalid unpack swizzle after leaving the block. The build, 31 worker CPU tests, 631 total unit tests and 12 server tests passed. All 33 PSP VFPU cases passed under the JS dynarec, interpreter and Wasm.
- Compared registers, PC, control words and source latch with JavaScript for 128 generated sequences at eight initial prefix settings, including all vector sizes. All 1,024 results matched. A Node loop of 30,000 blocks with 48 quad moves each took a median 32.94 ms with direct emission disabled and 7.71 ms enabled over seven warm runs.
- In Chrome at 4× the unprefixed quad move count fell to 168,400 in 27 frames, around 6,200 calls per frame versus 23,800. Holding the stick forward from slot 4 for 5.5 seconds gave 191 frames in 6.089 s before and 194 in 6.068 s after. A longer warm run reached 294 frames in 8.085 s (36.4 FPS, 60.8% speed). The short run difference is small relative to variation. MediEvil remains in the slow group. The larger generated blocks trade code size for fewer transitions.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
