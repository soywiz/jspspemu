# Estimate the GPU cost of scaling PSP scanout to UHD

## Question

Can the WebGPU player post-process a frame at 4K while leaving game surfaces at the current 4× default?

## Findings

The [driver](../../src/core/gpu/webgpu/driver.ts) renders 1920 × 1088 visible pixels inside a padded 2048-wide texture. The developer antialiasing toggle doubles each internal dimension and averages four samples back into one. This also multiplies intermediate surface area by four. A screen filter can instead run in [copyToDisplay](../../src/core/gpu/webgpu/framebuffer.ts) on each new presentation, before the browser compositor. It needs a separately sized output canvas, clamped visible UVs and a fallback for the software display. Preserve the PSP aspect ratio at UHD by drawing 3812 × 2160 with 14 pixels of padding on each side.

## Measurements

Used Chrome on Apple Metal 3 with WebGPU timestamp queries and shader-f16. Ran an offscreen WGSL test with a synthetic diagonal edge pattern. Each trial alternated the three variants, skipped ten warmups and collected 120 GPU intervals per variant. Read back only timestamps. Reported times are quantized and cover the indicated GPU passes in isolation.

| Path to 3840 × 2160 | Median | 95th percentile |
| --- | ---: | ---: |
| Bilinear | 0.13 ms | 0.20 ms |
| Spatial edge smoothing with seven filtered taps | 0.26 ms | 0.46 ms |
| Three FP16 3 × 3 convolution passes plus a residual upscale | 0.52 ms | 0.92 ms |

The synthetic convolution uses four channels, two temporary RGBA16F textures and deterministic placeholder weights. It measures the work of a tiny network. It has no trained model and gives no image quality result. A shorter 36-sample run also yielded 0.13 and 0.52 ms medians for the baseline and convolution.

## Limits and next checks

This was a feasibility experiment. The player settings and runtime remain unchanged. The results exclude simultaneous game rendering, presentation, mobile GPUs and browsers without FP16. [SMAA](https://www.iryoku.com/smaa/) is a candidate for spatial antialiasing. [Anime4K-WebGPU](https://github.com/Anime4KWebBoost/Anime4K-WebGPU) demonstrates neural scaling in WebGPU. Neither was timed here. A trained model needs separate evaluation on HUD text, sprites, video and moving geometry. [FSR2](https://gpuopen.com/manuals/fidelityfx_sdk/techniques/super-resolution-temporal/) needs inputs including motion vectors that a PSP scanout does not provide.

## Prompts

> Y oye, sería viable implementar un fullscreen scaling modernos de estos basadoa en ia en webgpu y usarlo para llegar a 4k y similares? Podemos hacer fullscrren antialiading moderno también?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
