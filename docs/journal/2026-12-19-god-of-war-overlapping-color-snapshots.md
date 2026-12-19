# Keep pending color snapshots available when the GE rebinds VRAM

## Problem

In the first Attica fight, Chains of Olympus renders into an RGBA8888 target at `0x04161800` and reuses the same bytes with RGB565 and twice the pixel stride. Rebinding the address replaced the cached color surface. The underlying GPU snapshot was still pending, but the aliased restore could no longer find it and downloaded the old render target through the canvas.

## Investigation

The split-worker profile attributed about 220 ms per second to the download of the RGBA8888 rows used by this one RGB565 restore. Widening the scissor limit gave essentially the same timings because the source was absent. Keying surfaces by format and stride recovered the source in this case. Tracking the snapshots with their VRAM writes also covers surface eviction and keeps the render target cache bounded. Raising the temporary buffer pool from 8 to 32 moved the waits from mapped readback to blocking downloads and yielded no throughput improvement.

PPSSPP resolves framebuffer aliases by address and byte stride, then converts from the selected surface's format. Its source lookup is also independent of the currently bound render target. [PPSSPP framebuffer manager](https://raw.githubusercontent.com/hrydgard/ppsspp/master/GPU/Common/FramebufferManagerCommon.cpp)

## Change

The framebuffer indexes GPU snapshots by their pending color writes. Both GPU-side restores and resident textures can use a snapshot until VRAM resolves or overwrites it, even if the cached color surface has already been replaced. The existing row coverage checks still determine which bytes can be copied from each snapshot.

## Verification

- The regression rebinds the same address from RGBA8888 at a pitch of 512 pixels to RGB565 at 1024 pixels. It expects exactly 59 row copies with no download. Against the previous framebuffer, the check reported zero GPU copies.
- The build, 254 emulator unit tests, isolated-server test, and targeted PSP graphics integration tests passed.
- Measured four to twelve seconds after restoring the same Attica state with the JavaScript dynarec and 2× render scale. The combined renderer and restore fixes reduced inclusive color upload time from about 254 to 27 ms per second and synchronous downloads from about 418 to 223 ms per second. Presented frames went from 13.8 to 14.5 per second and guest clock speed from 65% to 70%. Mapped waits and CPU execution remain significant.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
