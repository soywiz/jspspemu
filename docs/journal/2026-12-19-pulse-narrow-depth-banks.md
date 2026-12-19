# Read narrow depth banks in physical VRAM order on WebGPU

## Problem

The 128×128 depth surface at `0x0415c000` is part of the address range later used for color and texture reads. Earlier decoding assumed a 512-wide depth plane, so the narrow surface triggered a synchronous readback for every frame.

## Change

Dispatch one invocation per pair of depth samples. The shader uses the workgroup count for the guest row pitch and the full host pitch for the snapshot. The texture reader now distinguishes source depth stride, texture stride and packed snapshot stride, including for CPU materialization. Keep the CPU fallback for unaligned banks, incomplete workgroups and other translations.

## Verification and risks

The new 256-wide texture case initially triggered an unwanted download. It now matches guest memory. Deno checked all 40,960 and 163,840 samples of nonuniform 128- and 512-wide depth planes. Both framebuffer restore tests, build, 299 unit tests and 11 PSP GPU tests passed. The third frame from the clean grid matched the prior build exactly. The steady trace showed one remaining RGB565 download per frame and roughly 17–20 FPS.

Driving beyond the starting line exposed a black 128×128 patch. Driving from the same clean state on `8f8683d` also reproduced it. An isolated depth attachment in a diagnostic build removed the patch. This is separate from the bank conversion and needs its own regression.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
