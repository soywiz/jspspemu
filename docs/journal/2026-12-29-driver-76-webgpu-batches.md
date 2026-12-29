# Measure WebGPU draw grouping in Driver 76

## Investigation

The [GE profile](2026-12-29-driver-76-ge-profile.md) showed substantial CPU wait time while the graphics worker interpreted display lists and prepared draws. This replay covered guest vblanks 13293–13593 from slot 4 in Driver 76 (Europe), using Chrome, Wasm, 4× internal rendering, xBRZ textures, turbo and identical input.

## Verification

- Keeping the pending draw batch open across `BOUNDINGBOX` left the number of GE batches effectively unchanged, at about 250,000 per replay. The normal state changes continued to end those batches. Warm windows took 5.287–5.473 s with the change and 5.329–5.450 s in the alternating controls. Every window presented 297 frames. The trial was retired.
- Reusing a `Uint32Array` for the WebGPU uniform offset gave warm windows of 5.335 and 5.439 s, within the control interval. This agrees with the earlier binding measurements in Spider-Man 3. The trial was retired. [WebGPU binding API](https://developer.mozilla.org/en-US/docs/Web/API/GPURenderPassEncoder/setBindGroup) · [Earlier binding measurements](2026-12-28-spider-man-webgpu-draw-binding-views.md)
- A separate trace counted 249,963 WebGPU draws during the warm window. Of these, 90,718 were indexed triangle-list draws with one instance. There were 51,628 consecutive pairs that also shared the render pass, pipeline, texture binding, geometry buffer, scissor, stencil reference and blend constant. None had contiguous index ranges in the current upload. Grouping these pairs would require repacking indices and choosing the associated uniform data per primitive. Core WebGPU has no multi-draw-indirect call. [Chrome WebGPU rendering guide](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/performance/large-scene-rendering.md)
- A follow-up confirmed coherent CPU RAM at runtime and bypassed the cache-shadow lookup independently for GE command words and bulk byte reads in dedicated worker builds. Warm control windows took 5.409–5.465 s, direct words took 5.348 and 5.404 s, and direct bytes took 5.430 and 5.444 s. The direct word path gained about one percent at the median and delivered about 55 FPS. These probes are upper bounds for the coherent path, before accounting for synchronization when the user changes cache mode. They were kept out of the shipping code.
- A second trace compared the packed uniform words for each consecutive pair with matching WebGPU bindings. The warm replay had 251,802 draws, with 52,025 matching indexed pairs. Of these, 939 differed only in geometry and plane addresses. No pair differed only in the vertex base, and the index ranges were still noncontiguous. The most frequent word differences outside addresses were in bone matrices, carried normals, and model-view-projection matrices. The comparison includes packed values unused by a particular shader. The strict result rules out a substantial reduction from sharing byte-identical uniform blocks.
- All replays compiled zero JavaScript CPU regions and showed no runtime dialog. Driver 76 remains in `5. slow`.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
