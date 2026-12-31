# Specialize the fogged textured strip shader on WebKit

## Investigation

The [Vineta K grid replay](2026-12-31-wipeout-mapped-color-readback-trials.md) spent most of its sampled GPU time rendering the two display framebuffers. Fogged, textured triangle strips with clipping and a depth test contributed the most vertices. The same draw state frequently used per-strip mip bias.

## Change

Select an asynchronous shader variant for the repeated strip after the existing draw and presentation thresholds at 4× or higher. The compiler can fold unused effects from both shader stages. Mip bias remains a uniform-controlled option so both strip forms share each render pipeline. Render state and the fallback use the existing paths while the variant compiles.

## Verification

Replayed 360 guest VBlanks from the European Vineta K grid checkpoint in headless macOS WebKit with Wasm, separate workers, 4× WebGPU, xBRZ and turbo. Two launches for each build used the same inputs and immutable GE worker bundles. Control and variant rendered 358 images on every pass and neither recorded JavaScript dynarec compilations or Wasm failures.

| Replay | Control | Variant |
| --- | ---: | ---: |
| First pass FPS | 44.57–45.33 | 44.32–46.94 |
| Repeated pass FPS | 48.13–49.38 | 52.07–53.11 |
| Repeated p95 VBlank interval | 24.78–25.28 ms | 23.28–23.82 ms |
| Longest first-pass interval | 124.56–125.30 ms | 120.12–131.28 ms |

A second alternating comparison used normal playback and the production variant bundle with the same render settings and inputs. Each replay presented 356 images. Cold throughput was 45.75–46.11 FPS in the controls and 46.18–46.46 FPS with the variant. Warm throughput moved from 49.15–49.89 to 49.53–52.68 FPS. The warm ranges overlap at normal speed. The first-pass stall persisted, ranging from 119.62–125.68 ms in the controls and 126.46–131.68 ms in the variants.

A shorter 200-VBlank turbo trace with GPU timestamp sampling and GE counters reached 41.39 FPS in the warm control and 41.30 FPS with the variant. The trace sampled 483 and 456 geometry passes for 241.0 and 271.9 ms, respectively. Timing the passes added overhead and the sampling selected different work in the two runs. This trace did not confirm a reduction in GPU time.

The regression verifies that the pipeline compiles only after warmup, that both strip forms use it, and that their outputs match the general shader pixel for pixel. Resetting the renderer preserves guest VRAM, so the fixture clears the target between comparisons to avoid inheriting pixels outside the next strip. The test failed on the previous build because it never requested a specialized pipeline. It passed in Deno on Metal, Playwright WebKit, and Chromium on Metal and SwiftShader. The full-game captures show the same race state. Small screen differences also occur between the controls, so the fixed rendering fixture is the pixel comparison.

The build, 1,787 unit tests, 14 local server tests and all 151 cases in the focused Wasm integration run passed.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
