# Compare MediEvil depth readbacks in JSPspEmu and PPSSPP

## Problem

MediEvil Resurrection reads a halfword at `0x0415a040` just after updating a GE list stall. JSPspEmu loses more time at 4× even though the depth values exposed to the PSP are at native resolution. [Acknowledging the GE update earlier](2026-12-20-medievil-depth-wait.md) moved almost all the wait into the subsequent VRAM read.

## Investigation

- JSPspEmu samples one scaled depth texel per native pixel in [the pack shader](../../src/core/gpu/webgpu/framebuffer.ts#L461). The 64×64 effect therefore represents 8 KiB of PSP depth values. The [measured two-plane canvas copy](2026-12-20-medievil-narrow-readback.md) is 32 KiB after narrowing the active rectangle. The [synchronous extraction](../../src/core/gpu/webgpu/readback.ts#L321) still waits for the draws and pack work queued before it. At 4× the host render attachments have 16 times the area, which increases potential raster, depth, and bandwidth work upstream of that native-size copy.
- In [PPSSPP's framebuffer manager](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/FramebufferManagerCommon.cpp#L1269-L1289), blocking framebuffer depth download on switch requires the `ReadbackDepth` compatibility flag and a surface at least 480×272. `UCES00006` has neither a `ReadbackDepth` nor a `SoftwareRasterDepth` entry. With the default lens flare occlusion setting the CPU depth rasterizer is enabled by the latter flag. Normal 16-bit guest reads load emulated memory directly. These paths explain why the native run can avoid waiting for a GPU depth download at the game read we traced. [Compatibility table](https://github.com/hrydgard/ppsspp/blob/29f0a23/assets/compat.ini) · [CPU raster selection](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/DrawEngineCommon.cpp#L1745-L1760) · [Memory read](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MemMap.h#L260-L283)
- When a PPSSPP path requests a depth download, it passes the scaled source extent and the native destination dimensions separately. Its shader can downsample on the GPU. Its fallback can download the scaled depth texture as floats before downsampling on the CPU. The output dimensions alone do not describe the wait or every backend's transfer volume. [Depth download](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/DepthBufferCommon.cpp#L167-L254)

## Verification

- Ran PPSSPP v2.0.2 with Metal and `--resolution-scale=4` on the Apple M1 Max, using an isolated Memory Stick and the European disc. The settings showed GPU texture upscaling off and graphics command buffering up to one. The in-game counter showed 60.0 FPS at the doorway in Dan's Crypt. Two six-second profiler windows with gameplay activity recorded 59.94 and 59.84 profiled frames per second, with median intervals of 16.64 and 16.65 ms. The frame reports contained zero `fb_readback` calls. They averaged 14.25 and 14.29 ms of sleep per frame, which indicates pacing headroom. These are host profiler intervals and CPU scope timings, not Metal GPU timestamps.
- The [earlier JSPspEmu resolution sweep](2026-12-23-medievil-compiled-vfpu-swizzles.md#resolution-and-remaining-cost) held the camera still in the second room. It measured 58.1 FPS and 5.05 ms per `getImageData` call at 1×, 56.8 FPS and 5.57 ms at 2×, and 48.9 FPS and 8.23 ms at 4×. The duration includes the work that must complete before JavaScript can read the pixels. The two emulators used nearby viewpoints and did not share a savestate or a texture upscale configuration, so these captures do not isolate the whole performance difference.
- The native trace does not identify the exact depth value returned to the game. Checking that value and its effect on visibility is necessary before changing our emulation path. A native-resolution result published before the guest load could preserve the value while avoiding the blocking canvas path. A software depth pass could also avoid waiting on the scaled GPU queue if the same result can be reproduced within the host CPU budget.
- `npm run build` passed. The index and both browser bundles on port 8001 matched the local build.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
