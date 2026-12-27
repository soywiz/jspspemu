# Blend unmasked RGBA4444 source-over in the WebGPU blend unit

## Problem

Falcon versus Gunrock in Power Stone Collection issued roughly 321 framebuffer copies per presented image at 4×. The trace attributed nearly all of them to unmasked RGBA4444 source-over with dithering, stencil and logic operations disabled. Two six-second control runs from slot 5 reached 21.1 and 23.4 FPS, with the PSP clock running at 66.1–75.5% speed.

## Change

The fast 16-bit path uses WebGPU source-over for that combination of GE state. The shader quantizes the source to four-bit RGB, and the host blend unit keeps the accumulated result at host precision until framebuffer packing. The precise option retains GE per-draw quantization. Blends with dither, stencil, logic operations or color masks use destination feedback.

## Verification

- The new unit test initially found no native blend. The WebGPU regression initially counted a destination copy in fast mode. After the change, eligible frames skip the copy and match the native blend to within one 8-bit channel value across all 256 source alphas. The test allows the small rounding difference from the precise four-bit path. The projected feedback tests use a zero dither matrix to keep exercising destination feedback.
- The production build, 674 unit checks, 12 serving checks, 61 WebGPU edge checks and 115 PSP GPU test executions passed. The fixture selection ran DXT5 twice, so it covered 114 distinct PSP tests.
- Two isolated trial runs from the same combat and settings reached 56.9 and 59.5 FPS at 100% guest speed. Copies fell to about 5.3 per frame. A twelve-second production build replay with movement and attacks reached 57.8 FPS and 96.8% speed while the GPU integration suite was also running.
- Chrome captures at the same guest vblank showed the same arena and effects with a small presentation timing difference. The pixel comparison uses the deterministic WebGPU regression, where both paths render the same input fragments.
- Power Stone 2 uses source-over with the stencil test enabled. A slot 5 arena replay in that title still averaged 3.9 FPS and 12.9% guest speed at 4×. The trace attributed all 66,554 destination copies to that state. The collection stays in the slow group pending that separate case.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
