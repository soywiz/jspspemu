# Retain overlapping 16-bit surfaces in Ys Seven

## Problem

The opening ship scene on the US disc was close to 30 FPS, but the GE used synchronous readback twice per frame. An RGBA5551 effect at `0x04112000` overlapped the first 112 rows of another 128-wide surface at `0x0411c000`. The next pass sampled both through the tail of a 512-wide texture at `0x040cc000`. The first download was in `storeColor`, the second in `captureGap`.

## Investigation and change

Allow fully packed 16-bit stencil targets to retain only the bytes that survive later writes when GPU restoration is available. That alone moved both downloads into texture capture. [PPSSPP checks byte pitch before treating an area as a direct texture view](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L1414-L1435) and [Jpcsp passes the guest buffer width separately](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3381-L3386). One rectangular host copy would include padding.

For matching 16-bit formats, copy groups of complete rows from the expanded RGBA plane, preserving stencil alpha. Step over the fixed host pitch for each strip. Keep the packed word path for 16-bit data interpreted as RGBA8888. Partial rows, unaligned ranges and unsupported format changes still use memory.

## Verification

- The new test initially downloaded one snapshot when storing the overlapping surface. With only the overlap change it downloaded two at capture. It now checks zero downloads, copy offsets and pitches, and the saved texture against every VRAM word for 5551, 4444 and 5650.
- Build, 313 unit tests, the server check, 20 PSP graphics cases and five standalone WebGPU restore tests passed.
- At 2×, slot 1, guest seconds 50–61, two ten-second windows measured 29.79 and 30.00 presented FPS. Downloads went from 59.6 per second taking 267 ms to zero. Time inside GE enqueue went from 456.5 to 124.1 ms per second, including waits for the renderer. These times overlap.
- Saved the later conversation to test slot 2, restored it with the uninstrumented build and advanced the dialogue. This measures the opening scene. It makes no prediction about combat.

## Visual comparison

Presentation 10 from the same isolated slot 1 with no input was byte-identical across builds, as was presentation 3. Later frames show different positions as the camera tracks the ship.

### Before

![Ship and water with two synchronous downloads per frame](images/2026-12-19-ys-seven-overlap/before.png)

### After

![The same ship and water with 16-bit surfaces retained on the GPU](images/2026-12-19-ys-seven-overlap/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
