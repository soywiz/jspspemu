# Isolate the WebKit cold pipeline delay in Attica

## Investigation

Replayed the first fight in Chains of Olympus at 4× with the Wasm CPU backend, native texture scale, FSR, FXAA and frame generation disabled. The first draw used two triangles for a through-mode sprite with 16-bit guest positions, constant color, native alpha blending and a stencil write. Its first stencil configuration was unique to that sprite in the replay. Weighted and textured draws started within the same first render.

A scratch pipeline expanded only the six indexed positions and passed the matrix, target offsets and constant color as vertex attributes. It retained the standard fixed blend and stencil state. The scratch GPU fixture compared the color bytes and stencil plane with the general renderer at 4×. The color comparison covered the fixture's drawn region and the stencil comparison covered the attachment. It also switched back to the general pipeline in the same pass to check resource binding.

## Isolated system WebKit results

Shader variants used previously unseen Metal input from a small source change. Timings are pipeline readiness after WGSL module validation in a detached WKWebView worker.

| Variant | Pipelines | Cold readiness | Repeat readiness |
| --- | ---: | ---: | ---: |
| General GE, alpha and stencil | 1 | 1,002 ms | 2 ms |
| Restricted solid sprite with the GE uniform and storage inputs | 1 | 582 ms | 1 ms |
| Solid sprite with vertex attributes | 1 | 81 ms | Under 1 ms |
| Original GE uniform parameters, first four Attica descriptors | 4 | 3,790 ms | 7 ms |
| Read-only storage parameters, same four Attica descriptors | 4 | 4,630 ms | 7 ms |

The storage variant demonstrates that changing address space for the full parameter block does not improve the measured pipeline readiness. The attribute route speeds up compilation of one suitable pipeline in isolation.

## Replay results

With the system shader cache retained, the scratch route used one attribute pipeline and 27 general pipelines. The control compiled 28 general pipelines. Across two 600-vblank runs at DPR 2, the scratch route averaged 47.10 and 49.38 FPS. The control averaged 47.33 and 49.75 FPS. The first vblank gap was 373 ms and 372 ms respectively. The 39 WebGPU framebuffer tests passed with the scratch route, including the new color and stencil equality check.

With fresh shader source and optional specializations disabled, the control's GPU buffer map took up to 2,122 ms and its queue fence took up to 1,514 ms. The run issued no asynchronous render pipeline requests and advanced 600 guest vblanks at 35.84 presented FPS. The repeated run measured 47.19 FPS, with a longest queue fence of 30 ms. Only disabling the lit specialization also left the initial stall. These waits have overlapping intervals. Fresh shader sources exposed a multi-second stall even with asynchronous specializations disabled.

## Native render call timing

One detached macOS trace spent 11.43 s in the synchronous part of a GE render. Its calls to create or bind a pipeline each returned in under 0.1 ms. The more detailed trace turned off mapped geometry uploads and still saw a 3.40 s synchronous render. Individual calls took 944 ms in `drawIndexed`, 957 ms in `setBindGroup`, 949 ms in `draw` and 946 ms in `createView`. These calls are nested inside GE render calls. The timings rule out mapped geometry uploads as a prerequisite for the stall. They identify where the GE thread stopped making progress, with the work inside the GPU process still unmeasured.

Prewarming the first eight descriptors on the same device took 12.60 s in a native run. All eight were ready before replay. A later mapped upload still stopped the render call for 11.63 s. The separate [geometry upload change](2026-12-30-webkit-geometry-upload-stall.md) targets the synchronous upload wait. The specialized solid sprite stayed in the experiment after the headless comparison found no gameplay gain.

The detached macOS view kept the WebContent process active and advanced all 240 guest vblanks in the native probe. Its document was hidden and did not report canvas presentations, so the headless Playwright results are the only FPS measurements. Both headless replay variants and the native guest run generated zero JavaScript dynarec regions and reported zero Wasm failures.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
