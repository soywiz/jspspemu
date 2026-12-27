# Prefetch translated depth for CPU visibility checks

## Problem

Syphon Filter Logan’s Shadow (Europe, UCES00710) repeatedly reads individual depth halfwords after submitting the scene. The GE worker spent about 1.16 seconds of a 3.3-second trace reading an offscreen canvas. A partial lookup captured a 32 × 32 window near guest coordinates (382, 4), but other queries reached (128, 4) and (177, 34). The small window then fell back to resolving the whole 512 × 544 color and depth readback. The renderer issued roughly 1,780 narrow GPU-to-GPU buffer copies per presented frame. Temporarily skipping those copies changed a stationary sample by less than 0.5 FPS, so the work moved to the synchronous reads.

## Change

Record which depth attachments receive CPU probes. For the next few submissions on those attachments, stage the immutable depth plane and map it asynchronously. When the plane is ready, use its data to materialize the translated VRAM spans while preserving newer CPU writes. One materialization lets later halfword accesses use shared memory. An outstanding map can be awaited at the existing safe worker barrier. On a miss, the existing synchronous path supplies the same depth samples.

A prototype mapped just the predicted rows. It served most warmed-up halfword probes but made some frames issue many more CPU-to-GE requests. In the movement replay that approach was slightly slower. The shipped path maps the current depth plane without color and materializes it once when available. The readback buffers are bounded per depth attachment and released when the attachment is reassigned or disposed.

## Verification

- The new WebGPU regression first failed because the next snapshot had no pending map. The fixed version prepares a read from a later submission, returns its updated depths and preserves a CPU halfword written next to a probe. Three existing unit fixtures construct the framebuffer without its constructor. The fixtures now supply the active depth attachment so they continue to exercise the synchronous path.
- Build, 663 unit checks, 12 serving checks and 100 WebGPU framebuffer, depth and edge checks passed. The PSP depth precision, stencil write-mask, depalettization and render-target screenshot cases passed 4 of 4.
- Four six-second movement replays in isolated Chrome used the same training save, guest input sequence, 1920 × 1088 framebuffer and xBRZ. The previous path presented 46.0 and 48.8 FPS with 1.51 and 1.71 synchronous canvas reads per presentation. The mapped-depth path presented 52.9 and 53.1 FPS at about 88.6% guest speed and averaged 1.00–1.01 synchronous reads per presentation. The capture 80 guest vblanks after restoring the same state matched byte for byte.
- Logan’s Shadow stays in `5. slow`. Timing in combat and full speed at 4× remain unverified. A synchronous depth read still occurs in the replay when the submitted plane is needed before its map is available.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
