# Measure resident vertices and merged draws in Juiced 2

## Vertex uploads

The clip cache already retains a copy of the GE vertex bytes when a later batch has the same vertices and a different transform. A prototype reused that verified copy as the identity of a persistent vertex upload in the WebGPU geometry buffer. The previous renderer uploaded the vertices with every draw. The trial kept indices and interpolation records on the existing per-submission path.

The two warm 160-vblank controls uploaded about 271.3 MB of geometry. Trials with 2 MiB and 8 MiB reserves uploaded about 151.6–152.5 MB, including the bytes placed in the reserve. All warmed runs presented 159 frames and reproduced the same final capture. The controls reached 55.33–56.50 FPS and the prototypes reached 54.90–56.79 FPS. Both sizes stored less than 0.8 MB of new vertices per warmed replay. The speed ranges overlapped, so the persistent buffer stayed experimental.

## Draw merging

A comparison of 283,565 WebGPU draws found 46,948 adjacent pairs with matching bindings, scissor, blend constant, stencil reference and shader parameters. The comparison excluded vertex base addresses and values that the shader replaced with packed vertex attributes. It also excluded passes with destination feedback or per-primitive texture planes.

The first prototype encoded absolute vertex addresses into a combined index stream. A second aligned the regular vertex uploads so it could rebase indices using the existing shader. The aligned path eliminated about 47,152 draw calls per warmed replay and reproduced the same final capture. It reached 53.90–54.05 FPS against 55.01–55.44 FPS in the controls. The absolute-address path reached 54.68 FPS in the counted replay. It also produced a 1.05-second interval on its first cold run with the modified shader. The measured gains in draw count did not improve playback, so both versions stayed experimental.

Every matched replay generated zero JavaScript dynarec regions and reported zero Wasm failures. The full `npm test -- --wasm` run on revision `374b7fe4` separately passed 1,294 unit tests, 12 serving tests and 818 integration cases. Juiced 2 remains in the slow category.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
