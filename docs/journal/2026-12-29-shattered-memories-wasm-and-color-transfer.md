# Retest the first snowy street in Silent Hill Shattered Memories

## Verification

Chrome restored slot 1 in the European release using the Wasm CPU backend and xBRZ textures. Each run advanced from vblank 36053 to 36473 with the same analog input. The first 60 vblanks were a lead-in. All four measured windows presented 360 frames and reported zero generated JavaScript CPU regions, Wasm failures or runtime dialogs.

| Render scale | First restore | Warm restore |
|---|---:|---:|
| 4× | 6.504 s, 55.35 FPS | 6.519 s, 55.22 FPS |
| 1× | 6.004 s, 59.96 FPS | 6.007 s, 59.93 FPS |

## Investigation

Across the full warm replay, including the lead-in, the GE made about 420 pitched reads at `0x04170000`. This route copied 128 RGB565 pixels across 256 rows with a 2,048-byte source pitch. Time inside those reads totaled 4.23 s at 4× and 1.56 s at 1×. The destination transfer still uses guest-size rows at both scales. The time includes waiting for earlier GPU draws and converting the snapshot. It does not measure the cost of copying the bytes alone. [Previous transfer investigation](2026-12-28-shattered-memories-packed-vram-transfer.md)

A bounded WebGPU timestamp capture sampled 1,024 passes at each scale, beginning after 80 resumed vblanks. At 4×, the draw passes for `0x04170000` and `0x0404C000` recorded 118.4 and 111.5 ms. At 1×, the corresponding passes recorded 62.5 and 56.7 ms. The GPU pass that encoded the canvas download for `0x04170000` accounted for 13.0 ms across 22 calls at 4× and 9.2 ms across 24 calls at 1×. The two main draw targets therefore account for most of the additional GPU pass time in this sample. The capture has different numbers of passes per target and covers a subset of the replay. The title remains in `5. slow`.

A separate trace attributed over 1,400 pass endings on the two main targets to the end of a render submission and 139 to preparing resident textures on `0x04170000`. Only one ending came from a destination color feedback copy. The draw configurations with the largest combined scissor area were lit, fogged and depth-clamped magnified meshes on `0x0404C000`, and lit, fogged untextured triangles on `0x04170000`.

## Specialize the untextured mesh shaders

Use fixed effect masks for the complete lit, fogged and depth-clamped untextured triangle configurations, with and without GE strip culling. Both shader stages retain exactly the same active flags as the general pipeline. The regression checks that both configurations use distinct cached pipelines and that adding texture or feedback, or dropping depth clamping, still selects the appropriate shader.

PPSSPP generates fragment shaders from feature bits and Jpcsp can select texturing and fog at compile time. The existing JSPspEmu shader equations remain in use. [PPSSPP fragment shader generator](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/FragmentShaderGenerator.cpp#L109) · [Jpcsp GLSL texture path](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader.frag#L462)

In the 240-frame comparison at 4×, the warm control took 4.311–4.322 s and the untextured specialization took 4.235–4.250 s. Specializing the two magnified textured configurations by themselves took 4.306–4.322 s. Combining both trials took 4.222–4.228 s. The shipped path uses the independently faster untextured variants. The final canvas fingerprint matched across all 16 windows, and each presented 240 frames with zero JavaScript CPU regions and zero Wasm failures.

Before the fix, the regression obtained the same general pipeline for the two variants. It passed after the change. The production build, all 1,293 unit tests, 12 serving tests and 75 WebGPU edge tests passed. Eight focused PSP lighting, filtering, transform, fog, depth and strip fixtures passed in Wasm and the interpreter. The first serving run could not bind a loopback port inside the shell sandbox. The same 12 tests passed with loopback access.

A second 4× comparison used the final source and measured 360 frames per run. Warm controls took 6.489–6.498 s and the revised shader took 6.352–6.383 s, or 56.4–56.7 FPS. All eight captures had the same final canvas fingerprint. During the 60-vblank lead-in, the longest guest interval on a first restore was 154–175 ms in the control and 140–163 ms with the revised shader. The measurements do not separate Wasm compilation from graphics and restore work. The street still falls below real time at 4×.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
