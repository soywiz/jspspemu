# SOCOM Tactical Strike framebuffer palette passes

## Problem

The opening Insurgencia mission ran at about 20 FPS at 4×. The game dropped to roughly two thirds of normal speed even after one-time shader compilation. The mission briefing menu stayed at 30 FPS.

## Investigation

Worker profiles showed that the emulation worker was mostly idle while the GE worker spent 1.28 seconds in `getImageData` during the 6.1-second profile. Tracing VRAM requests traced those calls to four framebuffer-as-texture draws per frame. The GE interpreted a 512-pixel RGB5551 framebuffer as T8 with a 1024-byte pitch. Four groups of nearest through-mode sprites accessed full-height 512-row texture views at the framebuffer base and at a 480-byte offset. Every sprite used integer endpoints and copied rows 0 through 271 at 1:1 vertically.

The general T8 resident path required the whole nominal height, which made it decline this view. The fallback could download a second page lying inside the unused texture tail. A 2.7-second trace found about 145 full 512 × 544 canvas readbacks when grouped by texture request, with the highest per-address pair accounting for 818 ms.

## Change

Fast sprite capture determines the used row count for a nearest T8 draw when all through-mode floating-point V values equal the integer screen Y coordinates. This proves that the draw samples inside the vertical edges without wrapping into the following row. The T8 capture keeps the original texture dimensions and captures only that row count from the packed framebuffer snapshot. The existing byte-index shader reads the original RGB5551 bytes, including the offset view. Unsupported footprints and nonresident data still use the existing paths.

## Verification

- Before the change the regression invoked a CPU readback. The WebGPU test now verifies that the view stays resident and that the first and last drawn rows preserve alternating palette bytes at 4× for the 480-byte offset.
- Production build, 660 unit cases, 12 player and serving checks, 54 WebGPU edge checks and 44 PSP GPU integration cases passed.
- In the same saved tutorial scene, Chrome with WebGPU at 4× went from 20 FPS and 67% guest speed to 29.8 FPS and 99% guest speed. A 2.7-second trace after the change recorded no canvas readbacks. An additional 6.5-second run with camera movement measured 30 FPS and 100% guest speed.
- Moved the ISO from `5. slow` to `ingame`. Later missions, combat under load and audio quality still need coverage.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
