# Count sprite clipping and cache reuse in Rotterdam

The warmed WebGPU profile after the depth clear fix still spent time clipping primitives and evaluating their planes. Instrumented the GE clipper in an isolated Chrome bundle and replayed Resistance: Retribution slot 4 for 180 vblanks at 4× with WebGPU and xBRZ textures. Both the cold and warm replays presented 177 frames. The counters ran from before the restore request through the final vblank, so they also include work during display restore. They do not measure production timing.

| Counter | Cold | Warm |
| --- | ---: | ---: |
| Clip calls after the through-mode and skinning guards | 36,891 | 40,627 |
| Sprite calls | 29,128 | 32,105 |
| Vertex flags evaluated | 1,234,636 | 1,367,840 |
| Vertex flags requiring the precise transform | 230,726 | 257,381 |
| Fully rejected batches | 7,363 | 8,098 |
| Partially rejected batches | 4,684 | 5,171 |
| Full clipping cache hits | 700 | 808 |
| Same vertex bytes with a different clipping result key | 528 | 592 |
| Vertex data copied into cache entries | 28.92 MB | 32.06 MB |
| Copied vertex data that could reuse the previous input | 0.30 MB | 0.33 MB |

No draw qualified for the sparse-index traversal. Avoiding copies when only the transform or indices change would save about 1% of the copied vertex data in this scene. The next geometry measurement can focus on the projected rectangles and the work done before fully rejected batches return. The renderer's rectangle expansion and GE clipper use different transform precision, so sharing computed positions would require matching both consumers' rounding behavior.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
