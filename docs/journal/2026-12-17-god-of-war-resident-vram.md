# God of War menu, resident VRAM, and campaign transition

## Problem

The Chains of Olympus menu showed missing geometry and ran at approximately 4 to 7 FPS. Later iterations improved throughput but flickered, and choosing a difficulty could still leave a black screen.

## Changes and investigation

A strip-batching fix preserved the winding of independent GE triangle strips (`7ef9c95d`). Profiling identified synchronous readback and color-row uploads, including a capture in which `getImageData` accounted for 41.8% of selected CPU time. Native blending bypassed compatible feedback copies, render targets stayed resident across passes, and framebuffer copies respected display aliases and written rows. The key sequence includes `80da094`, `dd66944`, `8192a04`, `8db7d55`, `4729fc6`, `042f549`, `71e17d4`, `b399893`, and `096f2db`.

Early hybrid runs still downloaded dozens of buffers per second and generally measured around 7 to 9 FPS. Later native fast RGB565 variants reduced the downloads and a short menu sample reached a median near 28 FPS. A render-only worker and browser mapped-buffer options were investigated alongside GPU-local copies. Presentation still needed explicit synchronization and correct framebuffer identity to avoid flicker. The main-menu improvement was measured separately from the campaign transition.

## Verification

The final targeted GPU run passed all six checks, including GE block transfer, render-target copy and depalettization, and rectangle drawing. Campaign traces reach later gameplay stages, while the short menu samples do not certify every scene's speed.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
