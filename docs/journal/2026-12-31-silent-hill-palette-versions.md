# Reuse indexed WebGPU textures across palette changes

## Problem

Silent Hill Shattered Memories (ULES01352) repeatedly binds the same indexed texels with alternating palettes in the snowy street. The texture cache already retained variants within a GE submission. Across submissions it reuploaded the decoded texture and invalidated the xBRZ image, so several small indexed textures were reconstructed throughout the replay.

## Change

The existing texture version cache now retains the decoded image when an indexed texture changes palette across submissions and every index plane matches under the same decode layout. The version lookup still checks the exact index and palette bytes. Revisiting a variant also reuses its scaled GPU image when available. Versions share the existing 24 MiB cache budget, and the scaled images share the existing scaler budget.

## Investigation

A probe using the interpreter watched the 64 KiB RAM destination of the pitched RGB565 download for 240 guest vblanks. It recorded zero overlapping accesses through the instrumented CPU and HLE memory methods. The result is limited to this segment and those methods. The transfer still publishes bytes to guest RAM, which compiled CPU loads and later scenes can read.

Two trials replaced xBRZ compute for tiny one-row or one-column textures with equivalent replicated pixels uploaded from the CPU. They reached 49.12 and 49.26 warm FPS against 49.19 in the neighboring control. The change did not improve throughput consistently and was discarded. A wider version-cache trial also reused variants for changing index data. Reuse based on identical indices and a palette change reached similar throughput in the tested scene.

## Verification

The new CLUT4 regression failed on the previous cache and passes with the change. It alternates three palettes across submissions and checks the uploaded pixel values after changing the indices. The scaler test verifies reuse after restoring a palette, retirement after changing the reconstruction factor, and disposal of both variants. All 1,778 unit cases and 14 local server tests passed. Seven targeted GPU fixtures for CLUT addressing, masks, offsets, shifts, exact texture rendering, render-target depalettization and RGB565 passed on both the Wasm backend and the interpreter. The web build passed.

## Playable replay

Replayed the same analog inputs for 300 guest vblanks after restoring the local street checkpoint at vblank 28,651. Both builds used WebGPU at 4×, xBRZ, the Wasm compiler worker and separate CPU and GE workers. The control changed only the version-retention condition in the built GPU worker. Every short run presented 297 images. The first restore and the in-session repeat are reported separately.

| Headless browser and build | First FPS | Warm FPS | Longest first / warm guest-vblank intervals |
| --- | ---: | ---: | ---: |
| WebKit control A | 47.74 | 49.42 | 129 / 53 ms |
| WebKit change A | 48.53 | 50.27 | 129 / 57 ms |
| WebKit control B | 47.77 | 48.86 | 120 / 103 ms |
| WebKit change B | 48.46 | 50.13 | 127 / 54 ms |
| Chromium control | 56.74 | 59.46 | 156 / 44 ms |
| Chromium change | 56.76 | 59.45 | 152 / 45 ms |

The last warm captures matched their controls pixel for pixel in both WebKit pairs and the Chromium pair. First-restore captures could vary even between two controls. The p95 guest-vblank intervals on the warm WebKit replays went from 22.48–22.50 ms to 21.38–21.70 ms. The two samples of the maximum interval varied between runs.

A separate 240-vblank trace recorded 2,542 xBRZ builds in the warm control and 201 with the change in the captured intervals. It recorded 2,220 exact variant hits across five guest texture addresses and a maximum sampled version footprint of 1,160,400 bytes. The cached pitched RGB565 download is still a render-to-RAM synchronization point, and the previous profile measured 2.45 seconds inside its staging-buffer map calls over a warm trace. That wall time includes queued GPU work.

A separate WebKit replay advanced 1,800 guest vblanks and presented 1,797 images at 48.72 FPS, with a 22 ms p95 interval and a 211 ms maximum. The short and long replays reported zero JavaScript dynarec compilations and zero Wasm compilation failures. These measurements cover the street checkpoint in headless browsers. The game remains below 60 FPS at 4× in WebKit. Installed Safari and later areas remain unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
