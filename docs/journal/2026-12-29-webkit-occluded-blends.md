# Skip clearly occluded blends at 4× in WebKit

## Problem

In the Chains of Olympus menu, the 4× WebKit render pass spent about 15–17 ms on the GPU. Timing draw groups implicated the large depth-tested blends near the end of the scene. The native depth test still ran, but the fragment shader had already performed texture and lighting work before producing its depth. [Render-scale profile](2026-12-29-webkit-chains-render-scale-profile.md)

## Change

Prepare an optional fragment pipeline asynchronously for large, read-only `less-equal` depth-tested blends in WebKit at high render scales. Draws use the standard pipeline while the variant compiles. Once it is ready, copy the current depth attachment into the existing sampled depth texture. Reuse that copy across read-only draws and refresh it after the next depth write. Draws that can write stencil keep the standard pipeline.

Reject a fragment early only when its depth exceeds the copied value by more than one PSP depth unit. The original hardware comparison still resolves fragments at the quantization boundary. Discarded invocations remain available as helpers for the later texture derivatives. A validation failure leaves the normal pipeline available. [WGSL discard behavior](https://www.w3.org/TR/WGSL/#discard-statement)

## Verification

Restored the same 4× menu checkpoint in headless WebKit with Wasm and native-size presentation. In an alternating control and treatment run, the control windows delivered 41.4 and 40.8 FPS. The first treatment window delivered 56.6 FPS while preparing the pipelines, and the next delivered 59.6 FPS with three variants ready. The longest vblank interval in those windows fell from 33–36 ms in the controls to about 20 ms with the variants enabled. All four samples advanced 300 guest vblanks and reported zero JS dynarec regions and zero Wasm failures.

Repeated the comparison with the final build while the wider regression suite was running. At device pixel ratio 1 the controls ran at 39.8–40.4 FPS and the treatment at 54.6–54.8 FPS. At device pixel ratio 2, with FSR active and a 3227 × 1714 canvas, the controls ran at 38.4–39.2 FPS and the treatment at 48.2–49.9 FPS. The 3D attachments stayed at 2048 × 1088 in both sets.

The new WebGPU regression compares the exact framebuffer around the depth boundary and after a nearer occluder is overwritten. It also checks that read-only blends share one copy until another depth write. The regression failed with the optimized pipeline disabled and passed with it enabled in headless WebKit. All 82 Metal-backed WebGPU edge tests passed on the final code. The installed Safari browser and other scenes remain outside this performance comparison.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
