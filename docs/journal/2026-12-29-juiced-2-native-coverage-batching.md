# Measure native texture plane batching in Juiced 2

## Investigation

The first HIN race still runs below full speed at 1× and 4×. The 160-vblank replay from slot 4 counted 339,458 draws at 1× and 283,567 at 4×. Grouping adjacent indexed triangles by render pass, pipeline, texture binding, scissor, stencil reference and blend constant gave an upper bound of 107,833 fewer draws at 1× and 59,622 at 4×.

A second diagnostic inspected the draw parameters for 80 vblanks. It found zero adjacent matches across all raw parameter words. At either scale only 240 pairs matched after excluding the vertex base, with a base difference that was a multiple of the vertex stride. The diagnostic compared unused and active words together, so the exact count of reusable bindings would require shader-specific checks. At 1× a large share of the differences came from the per-triangle texture and coverage planes.

## Trial

At native resolution the renderer expands each triangle individually before applying GE subpixel coverage in the fragment shader. The prototype packed those expansion and coverage values alongside the texture coefficients, pulled the original indices in the vertex shader, and looked up the fragment coefficients by the native primitive index. It retained the per-triangle sampling formulas and kept the existing draw path for destination feedback, texture projection, and adapters without the primitive index feature.

Each Chromium run covered guest vblanks 53756–53916 from slot 4 and presented 159 frames. All twelve runs had the same final canvas fingerprint, zero generated JavaScript dynarec regions, and zero Wasm failures.

| 1× replay | Existing renderer | Prototype |
| --- | ---: | ---: |
| Warm draws | 339,456–339,458 | 291,727–293,545 |
| Warm FPS | 52.95–54.33 | 54.10–54.48 |
| Turbo FPS | 54.59–55.02 | 54.96–55.87 |
| Longest cold interval | 244–252 ms | 222 ms and 3,817 ms |

The prototype reduced draw calls by about 14%. Throughput ranges still overlapped. Its first cold run had a multi-second frame interval with the new WebGPU pipeline, and a fresh worker in the same Chromium session did not reproduce that interval. The test did not isolate shader creation from other work within the long frame. The prototype and its shader stayed outside the shipped build.

## Verification

The production player identified itself as `374b7fe4` in Chromium, restored slot 4 at 4× through Quick Load, and advanced the race without page errors or error dialogs. Juiced 2 remains in the slow category.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
