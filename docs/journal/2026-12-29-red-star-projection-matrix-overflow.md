# Preserve the GE drawing matrix after excess projection writes

## Problem

After the startup fix, The Red Star reached chapter 1 with a responsive HUD and a black 3D scene. The failure reproduced with Wasm at 4× and with JavaScript at 1×. PPSSPP's hardware investigation found that this game issues extra `PROJMATRIXDATA` commands after filling its projection matrix. On PSP the extra commands change what the CPU reads back while leaving the drawing matrix intact. [PPSSPP hardware investigation](https://github.com/hrydgard/ppsspp/pull/9136)

## Change

Track the advancing projection cursor separately from the four bits returned by `sceGeGetCmd`. Accept the first 16 writes for drawing. Keep extra writes as overrides to the corresponding wrapped slots when `sceGeGetMtx` or a PSP GE context save reads them. Context restore applies the saved values to both views. The overrides occupy previously unused words in the existing GE state block, so they travel through the worker and emulator save states without changing the block size. [PPSSPP command implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Software/SoftGpu.cpp) · [PPSSPP GE context handling](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/GPUState.cpp)

## Verification

- The regression failed before the fix because the seventeenth write replaced the first projection coefficient. It now verifies the drawing matrix, wrapped cursor and readback values, and the PSP context round trip. All 1,391 unit tests and 12 serving tests passed.
- The GE get, context, drawing-command and homogeneous-clipping PSP autotests passed on Wasm.
- In headless Chrome with Apple WebGPU, Wasm and 4× rendering, a new profile saved successfully and loaded chapter 1. The character and the first corridor rendered, and movement and pause responded. The test covered the first playable scene, so the ISO moved to `ingame`.

## First scene in chapter 1

Both captures use the same release, character, camera and 4× render settings. In the first corridor the starting HUD appears in both captures. The projection fix restores the surrounding geometry and the character.

![The starting corridor with a visible HUD and a black 3D scene](images/2026-12-29-red-star-projection-matrix-overflow/before.png)

![The starting corridor with the character and scene geometry visible](images/2026-12-29-red-star-projection-matrix-overflow/after.png)

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
