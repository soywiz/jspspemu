# Profile the later part of the first HIN race

## Reproduction

Replayed the European first HIN race on `0e72360b` in Chrome with Apple WebGPU, xBRZ, dedicated CPU, GE and Wasm compiler workers, and display post-processing disabled. Started each replay in a fresh browser context with demand-only Wasm. Saved a separate local checkpoint at guest VBlank 12,915 by advancing 420 VBlanks from the original race snapshot. The later benchmark holds Cross for 240 VBlanks from that checkpoint. The snapshot contains no Wasm compilation hints.

## Measurements

The longer replay still slowed near the end. In the 3× trace, draw-sync waits grew from 1.48 s in the second 120-VBlank interval to 1.88 s in the last. Sampled GE draw preparation rose from 226,000 to 246,000 calls across those same windows. Total geometry and uniform uploads rose from 451 to 563 MiB. The trace showed no framebuffer readback waits. The accumulated times describe overlapping host work. Disabling playback throttling reached 45.26 FPS in the last 120-VBlank window, within the variation of the normal-speed measurements.

The final interval added 80 non-readback submissions when the 2 MiB uniform buffer filled during 512-pixel target passes. The later checkpoint produced 239 presentations per measured split-worker replay.

| Later checkpoint at 3× | FPS after the first 60 VBlanks | Maximum VBlank interval |
| --- | ---: | ---: |
| 2 MiB uniform buffer controls | 48.97–49.28 | 189.32–193.17 ms |
| 3 MiB uniform buffer | 48.89–48.97 | 192.53–196.35 ms |
| 3 MiB uniform buffer and 6 MiB reusable staging limit | 49.00–49.47 | 190.52–190.91 ms |
| Split workers with xBRZ disabled | 49.08 | 196.52 ms |
| Adjacent split-worker control with xBRZ | 49.39 | 196.57 ms |

Alternate worker configurations advanced all 240 guest VBlanks but presented only 129 images with the unified worker and 13 with the renderer worker. Their guest progress alone does not establish playback speed.

## Clipping trials

A validation pass compared a whole-mesh bounding-box rejection against the existing precise clipper. All 18,263 rejected batches agreed, representing 1,911,719 positions. In two 600-VBlank comparisons, the variant reached 50.51–50.87 FPS over the full replay against 48.84–49.74 FPS in its controls. In the last 120 VBlanks it reached 46.38–46.45 FPS against 45.33–46.11 FPS. The final game crops matched.

At the later checkpoint, preserving the previous independent cache entry when rejecting a full mesh reached 49.35–49.98 FPS after the first 60 VBlanks. Nearby controls ranged from 47.35 to 48.91 FPS. Changing the per-box vertex count from 32 to 16 or 64 reached 47.37 and 48.20 FPS. Taking the viewport coordinates once per clipping call produced overlapping times on the full replay.

## Change and verification

Retain an enclosing box for cached, independently owned triangle meshes. Reject a mesh when the entire box falls outside one GE clip plane, the draw has valid vertex indices and the caller is requesting visibility alone. Preserve the previous exact clip result for its own transform and indices. Discard the enclosing box when the cached geometry changes.

The regression observed 180 position reads before the change and zero afterward on a rejected 60-vertex strip. It checks the empty triangle result, an out-of-range index, and a geometry update that crosses the plane. An independent comparison verified 12,000 combinations of vertex formats, transforms, viewports and indices against the existing clipper. An audit of the production shortcut matched all 7,808 sampled rejections in the late Juiced 2 checkpoint and all 1,664 in a Spider-Man 3 corridor replay.

| Chrome replay | Control FPS after the first 60 VBlanks | Corrected FPS after the first 60 VBlanks | Corrected maximum interval |
| --- | ---: | ---: | ---: |
| Juiced 2, late race, 3× | 43.99–48.60 | 47.93–49.19 | 194.64–200.41 ms |
| Spider-Man 3, corridor, 4× | 59.34–60.18 | 59.74–60.01 | 223.36–228.52 ms |

Juiced 2 presented 239 images in all four comparisons. All four final game crops matched pixel for pixel. The Spider-Man 3 runs presented 354–357 images and closed at different animation moments. All eight replays reported zero JavaScript dynarec compilations and zero Wasm failures. Juiced 2 still has a sustained throughput gap later in the race.

The production build, all 1,825 unit tests and 15 server checks passed. Six PSP clipping and primitive fixtures passed separately on Wasm and the interpreter.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
