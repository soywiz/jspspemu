# Cache additive and stencil pipelines with numeric keys

## Investigation

Profiled the first HIN race at slot 4 in Chromium with the Wasm CPU backend and xBRZ textures. The 4× replay recorded 1,947 ms of idle samples in the CPU worker and 366 ms in the GE worker. The GE profile included 148 ms in pipeline lookup, along with clipping, draw preparation and command encoding. The worker profiles overlapped and their sample times cannot be added to estimate frame duration.

An 80-vblank diagnostic replay at 4× counted 141,975 render pipeline lookups. Of those, 134,494 used the descriptor serializer, mostly for stencil draws. The immediately preceding draw used the same pipeline in 56,528 cases. Comparing the previous descriptor before its lookup produced 52.49–53.39 warm FPS, overlapping the two controls at 52.43–53.94 FPS.

## Change

Pack the raster state, additive blend factors, and stencil masks and operations into an exact 53-bit integer. Dynamic blend constants and stencil references keep their existing bindings. The descriptor serializer handles non-additive blending, expanded lines and values outside the packed ranges. A prototype also compared the previous descriptor first. It reached 55.54–55.95 warm FPS, overlapping the numeric key alone at 55.19–56.96 FPS. The release uses the numeric key alone.

## Verification

The new test failed on the serialized keys. It now distinguishes changes to blend factors, stencil masks and operations, topology, shader, culling, and depth state. It also checks the effective default stencil face and the serializer paths. A separate generated comparison tested 65,536 distinct descriptors and found no collisions.

The production build, all 1,296 unit tests, and all 12 serving tests passed. Ten PSP graphics fixtures passed on both Wasm and the interpreter. They cover stencil write masks, RGBA and RGB565 blending, culling, lighting, and coverage of lines, points and triangles.

All Chromium runs advanced guest vblanks 53756–53916, presented 159 frames and retained the same final canvas fingerprint within each scale. They generated zero JavaScript dynarec regions and reported zero Wasm failures.

| Replay | Existing renderer | Numeric pipeline key |
| --- | ---: | ---: |
| 4× cold FPS | 47.94–48.11 | 50.29–50.44 |
| 4× warm FPS | 52.48–52.64 | 54.66–55.18 |
| 4× warm turbo FPS | 53.38–54.46 | 55.18–56.38 |
| 1× warm FPS | 54.39 | 58.09 |
| 1× warm turbo FPS | 55.35 | 59.32 |

The 4× figures use two launches per build. The 1× figures use one launch per build. The earlier Wasm integration suite was running during these comparisons. The first cold resume at 4× still included a 215–232 ms interval with the new keys, and the race remains in the slow category.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
