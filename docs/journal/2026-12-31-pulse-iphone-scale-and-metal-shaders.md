# Compare WipEout Pulse scales and PPSSPP's native Metal shaders

## Scale comparison

Used the European Moa Therma White checkpoint at VBlank 5461. Headless WebKit ran with an iPhone 15 Pro landscape viewport, DPR 3, split workers and Wasm on the Mac's Apple GPU. The user's iPhone measured about 50 FPS at 1× and 15–20 at 2×, while native PPSSPP delivered 60 FPS at 4× on that phone. The emulated viewport reproduced the mobile layout but did not reproduce that performance gap.

A pair of 360-VBlank normal-speed traces used xBRZ texture reconstruction with the presentation filters disabled. They sampled every eighth command encoder. The repeated 1× and 2× runs reached 59.57 and 59.58 presented FPS. For the 401 sampled geometry passes at 1× and 400 sampled passes at 2×, accumulated GPU time rose from 270.4 to 362.4 ms. Auxiliary compute rose from 11.3 to 31.2 ms across 224 and 315 sampled passes. Readback staging compute fell from 27.9 to 23.6 ms. These sums describe sampled passes, not per-frame latency or the cost on an iPhone.

At 2× JSPspEmu can reconstruct eligible non-mipmapped textures using xBRZ, allocate larger render targets and choose different paths for strips, sprites and framebuffer copies. Disabling texture reconstruction at 2× on this Mac changed warm turbo from 95.77 to 95.48 FPS. With FXAA enabled at 2× it measured 94.53 FPS. The viewport's height stayed below the threshold where the FSR pass runs. The follow-up material trace counted 4.38 million submitted indices. Its dominant states were fogged, textured strips with depth and up to four additional mip levels. No sampled draw used the GE fragment flags for destination-color feedback or stencil-based blending. The measured workload does not establish feedback as the cause of the reported drop.

## PPSSPP and shader trials

PPSSPP 2.0.2 (`facf1f401c5fe1cf56c66463352c80ec1f2f7419`) translates its generated Vulkan GLSL through SPIR-V to Metal on iOS. It uses hardware color texture sampling and, for individual games that need it, applies an approximate PSP truncation after bilinear filtering. Its GLSL path retains high-precision texture coordinates and screen-linear fog. Reduced precision appears in specific shader paths. Native Metal also supports reading the previous fragment color directly, packed 16-bit textures, and storing per-game pipeline keys for background compilation. WebGPU cannot expose the Metal destination-color operation through the PSP shader used here. [PPSSPP Metal backend](https://github.com/hrydgard/ppsspp/blob/v2.0.2/docs/metal-backend.md) · [PPSSPP fragment shader generator](https://github.com/hrydgard/ppsspp/blob/v2.0.2/GPU/Common/FragmentShaderGenerator.cpp#L655) · [WGSL half precision](https://www.w3.org/TR/WGSL/#enable-extensions)

| Trial on desktop WebKit | Warm turbo FPS at 2× | Warm turbo FPS at 4× |
| --- | ---: | ---: |
| Unmodified shader controls | 95.44–95.77 | 87.38–88.06 |
| Nearest mip-level choice and native texture-coordinate division on selected draws | 95.96 | 88.88 |
| `f16` fog arithmetic with the adapter feature enabled | — | 88.93 |
| Hardware bilinear sampling within each mip atlas rectangle | 94.56 | 86.86 |
| Request the existing exact fogged-strip specialization at 2× | 95.08 | — |

The atlas sampler used hardware filtering only away from repeat seams, kept the manual filter for alpha or color tests, and retained mip selection and inter-level blending. This tests single-level filtering in the existing atlas, not PPSSPP's complete native mip-chain path. About 2.70 million indices in the 2× material trace met its draw-level conditions before the seam check. The half-fog and hardware-filter runs both had a cold interval above 750 ms at 4×, while the nearby controls were 145–149 ms. The repeated results did not establish a sustained gain from the reduced-precision or hardware-filter trials. The variants stayed in the benchmark harness, and the automatic quality ladder was left unchanged. Physical iPhone profiling is still needed to account for the difference reported there.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
