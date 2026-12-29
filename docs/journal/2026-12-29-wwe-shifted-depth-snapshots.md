# Preserve GPU snapshots across shifted depth writes in WWE 2006

## Investigation

Restored the same European WWE SmackDown vs. Raw 2006 exhibition checkpoint at 4× on Apple WebGPU in muted headless Chrome. After 60 lead-in vblanks, each run measured 480 vblanks and presented 240 frames. Before the fix, the JavaScript setting took 9.85 s and dedicated Wasm took 10.01–10.70 s. An initial warm turbo run took 8.59 s with each setting. All captures ended on the same frame. The dedicated engine used its compiler worker and reported zero generated JavaScript regions and zero Wasm failures.

The CPU workers spent about 2.2 s in synchronous GE enqueue and stall-update waits in each profiled run. The GE worker spent 1.21–1.35 s in canvas extraction. A separate trace found 269 full color-and-depth snapshot downloads. Each came from registering a shifted 512-pixel-pitch depth write over an older translated depth plane. The write's enclosing eDRAM range included gaps, so it forced the old snapshot to download before registration.

PPSSPP treats the WWE audience's offset render targets as separate framebuffers and gates eager depth downloads on a compatibility flag. Jpcsp's depth copy writes 16-bit depth words back to the guest address. The JSPspEmu fix keeps the existing depth values and address translation, including the bytes the shifted surface leaves untouched. [PPSSPP compatibility table](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/assets/compat.ini#L1746-L1766) · [PPSSPP depth download](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/Common/FramebufferManagerCommon.cpp#L1269-L1289) · [Jpcsp depth copy](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L8059-L8068)

## Change

Register full-width, 32-byte-aligned shifted GPU depth surfaces as their contiguous physical eDRAM spans. Reuse the translated depth layout from the software depth path. The earlier snapshot retains ownership of the bytes between spans until they are overwritten or actually read.

## Verification

- The regression registers two overlapping snapshots and checks each physical depth word after a readback. The baseline eagerly downloaded one snapshot at registration. The revised path kept both snapshots resident until the readback. The build, 1,435 unit tests, 14 serving checks, 81 WebGPU edge tests, and 45 WebGPU depth and restore tests passed. Seven PSP fixtures passed on Wasm, covering depth precision, eDRAM swizzling and overlapping transfers.
- At 4×, the revised runs took 9.51–9.54 s in normal mode and 7.51 s in warm turbo. Browser traces recorded zero synchronous snapshot downloads with the change, compared with 269 on each matched control. The uninstrumented build took 9.70 s in a final normal-mode replay. All runs presented 240 measured frames, produced identical final canvas pixels, and recorded zero JavaScript regions or Wasm failures. WWE remains in `5. slow` because the normal run is still below the game's 30 FPS cadence.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
