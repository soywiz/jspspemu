# Avoid full-screen copies for independent fixed blend factors

## Problem and change

Tomb Raider Legend uses pairs such as `0xd0d0d0` and `0x303030` for additive blending. WebGPU offers one blend constant. The existing inverted factor path cannot handle these values because their sum is 256 per channel. Copying the full 960 × 544 target before every affected triangle cost thousands of copies per second.

Following the [PPSSPP pre-source case](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L498-L514), calculate the fixed source term in the fragment shader after fog and leave the destination constant to WebGPU. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader.frag#L862-L887) also treats the factors as independent. Restrict this to fast RGBA8888 addition. Precise mode keeps both integer terms. Hardware rounding can introduce a one-level difference per draw in the destination term, which can accumulate across layers.

## Verification and limits

The new unit expectation initially saw no native blend. The build, 311 unit tests, server check, seven PSP graphics cases and ten standalone WebGPU checks passed. The new GPU test covers all 256 destination values with different factors on each channel. It requires an exact match in precise mode and at most one level of error in fast mode.

At the first Bolivia checkpoint, feedback copies fell from about 8,178 to 57 per second. The 2× test slot 2 mean changed only from 28.93 to 29.13 FPS between guest times 80 and 91. The menu was still around 23 FPS. Profiling showed the GE worker spent most of its time issuing small batches, with frequent transitions between triangle strips and triangle lists.

## Visual comparison

Both images are presentation 3 from isolated slot 1, with no input at 2×. The two PNGs were byte-identical. Later animation frames can differ in timing.

### Before

![Tomb Raider title screen using destination copies](images/2026-12-19-tomb-raider-fixed-blend/before.png)

### After

![The title screen with the fixed source term computed in the shader](images/2026-12-19-tomb-raider-fixed-blend/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
