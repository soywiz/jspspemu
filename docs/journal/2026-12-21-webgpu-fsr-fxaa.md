# Upscale WebGPU scanout with FSR 1 and smooth edges with FXAA

## Problem

The 4× player let the compositor stretch a 1920 × 1088 image to UHD. Increasing the internal scale multiplies the cost of offscreen passes and framebuffer effects. The swap chain also includes 32 hidden PSP columns, and the GE may allocate extra rows.

## Change

The launcher measures the fitted player height in physical pixels and stores separate, opt-in FSR and FXAA settings. Both worker paths and the main thread use the same presentation code. FSR runs above 1080p only when enlarging the image, capped at 2160 visible lines. The 4K viewport shows 3812 × 2160 pixels at the original aspect ratio. The padded canvas is 4066 pixels wide.

[PresentationFilter](../../src/core/gpu/webgpu/presentation.ts) accepts the resolved GE image, applies optional FXAA at render resolution, then the [WGSL port](../../src/core/gpu/webgpu/presentation_shader.ts) of [AMD FSR 1](https://github.com/GPUOpen-Effects/FidelityFX-FSR). EASU reconstructs edges and RCAS sharpens at one stop of attenuation. The filters never write to emulated memory. [Temporal FSR](https://gpuopen.com/manuals/fidelityfx_sdk/techniques/super-resolution-temporal/) needs inputs such as per-pixel motion vectors and a jittered projection that we cannot reliably recover from the final image.

## Verification and limits

The first frozen-frame comparison produced identical captures because a debugger redraw left the surface dirty. Refresh now presents a complete frozen surface without consuming the next guest frame. In Chrome with separate CPU and GE workers, Lights maintained 60 reported FPS while switching between 1080p, 1440p and 2160p. Confirmed turning FSR off restores the original swap-chain size. The build, 534 unit tests, four server tests and a Deno WebGPU test passed. The latter checks all three filter combinations using a diagonal and bright red hidden padding.

The software display remains on Canvas 2D. Performance with a heavy game may differ. The setting is independent of texture filtering and the existing developer supersampling option.

## Screenshots

Lights frozen at frame 224, 4× rendering in a 3840 × 2160 browser viewport. FSR off and on, with FXAA off. View at full size to see the edge differences.

![Before, Lights at 4K](./images/2026-12-21-webgpu-fsr-fxaa/fsr-before.png)

![After, Lights at 4K](./images/2026-12-21-webgpu-fsr-fxaa/fsr-after.png)

Same frozen frame in a 1920 × 1080 viewport. FXAA off and on. FSR is inactive at this size.

![Before, Lights at Full HD](./images/2026-12-21-webgpu-fsr-fxaa/fxaa-before.png)

![After, Lights at Full HD](./images/2026-12-21-webgpu-fsr-fxaa/fxaa-after.png)

## Prompts

> Implementa escalado 4k con FSR cuando nuestro canvas tiene una resolución auperior a fullhd y FXAA opcional aunque estemos a fullhd

> y FSR 2 no sería mejor? o FSR 3?

> podemos añadir estas cosas deshabilitadas por defecto pero que se puedan togglear

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
