# FSRCNNX as a WebGPU presentation upscaler

## Finding

The official [igv FSRCNNX 1.1 release](https://github.com/igv/FSRCNN-TensorFlow/releases/tag/1.1) includes the general-purpose `FSRCNNX_x2_8-0-4-1.glsl`. Inspection of the release asset showed 14 mpv luma hooks. All convolution passes run at input resolution, and the final pass rearranges four predicted values into a 2× output. The asset header specifies LGPL-3.0-or-later.

The existing `ScanoutUpscalePass` in `src/core/gpu/webgpu/presentation.ts` already crops the visible PSP image into a GPU texture and accepts 2× reconstruction. A WGSL port could reuse that entry point and the `rgba16float` intermediate format used by Anime4K. In compute, each pair of four-channel outputs can be written together, with the original feature maps retained for the residual stage. The port needs explicit luma extraction and recombination with resized chroma because the mpv shader runs in a luma hook. A reference comparison needs to account for the color matrix and chroma resampling.

## Performance and verification

The shader has roughly 2,856 convolution multiply-accumulates per input texel before luma and chroma handling. Applying it at the PSP's native 480 × 272 yields 960 × 544 and about 0.37 billion multiply-accumulates per frame. A 2× render input quadruples that cost, and a 4× input multiplies it by 16. The first prototype should use the general-purpose model at native input and reuse the final display scaler for larger screens. Compare the output against the mpv shader and measure GPU time, frame pacing, HUD legibility and temporal stability against the existing Anime4K and FSR 1 paths.

Reviewed the release asset and the current presentation code. Runtime performance and visual quality remain unmeasured.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
