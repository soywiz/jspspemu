# Keep Splinter Cell Essentials sprite effects in VRAM

## Problem

The first cemetery scene ran below the original speed at 4×. A sample from Chrome's CPU profiler showed the GE worker reading full framebuffer snapshots through the canvas and converting the captured RAM rows from RGBA5551 before texture upload. The game used a 512-row RGB565 texture to reduce the 272 visible rows and 256-row RGBA5551 textures for offset effects limited to 128 rows. The excess RGB565 rows overlapped two RGBA5551 render targets shifted by half a row.

## Change

Limit the capture for bounded, upright 16-bit sprites with clamped bilinear filtering. Keep two rows beyond the largest V coordinate for interpolation and filtering. A capture can now combine the surviving portions of shifted color targets, reinterpreting their native 16-bit words on the GPU. Each partially covered row still falls back to VRAM when the available GPU portions leave a gap.

## Verification

- Replayed guest vblanks 14000–14256 from the same existing slot 5 twice per build in Chrome with the JavaScript dynarec, WebGPU, 4× and xBRZ. The original build took 5.39 and 5.49 s. The changed build took 4.29 and 4.27 s against 4.27 s of guest time. Both builds presented the same number of frames from state restore to the end of the run.
- Across each restore and replay, the three relevant textures copied about 1.05 GiB of RAM spans per run before the change and about 8.7 MiB afterward. The GE worker recorded 392 and 399 lazy downloads before the change and zero and five afterward. The fixed replay retained the same scene and HUD in visual inspection. Its end-of-window captures differ by 0.19% normalized RMS.
- Both new unit regressions failed with the previous code. The WebGPU regression compares a filtered sprite over shifted RGBA5551 targets against the same native words supplied through RAM. It asserts pixel equality and fails if the resident path requests a CPU download.
- The web build, 844 unit tests, 12 server tests, 121 standalone WebGPU tests, and six PSP GPU fixtures passed. The PSP fixtures cover texture coordinates, texture dimensions, block transfer, overlapping transfer, and VRAM mirrors.

The measured cemetery route now runs at the original speed. Later missions remain unverified, so the ISO stays in `5. slow` pending broader gameplay checks.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
