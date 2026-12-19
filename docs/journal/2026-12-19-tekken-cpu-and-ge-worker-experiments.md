# Tekken combat profiling and worker experiments

## Problem

Tekken ran at around 4 FPS at the start of the investigation. The goal became retaining the game's 60 FPS cadence in an actual Arcade fight.

## Changes and investigation

Stable changes reduced fast VFPU matrix allocation, preserved reachable Allegrex loop tails, reused the guest clock inside compiled regions, kept unchanged WebGPU bindings, and avoided per-vertex clipping for bounds entirely inside the GE viewport. See `2ebceb4`, `345fb6b`, `a79cb38`, `dbb3772`, and `c165ace`. Compatible packed RGBA5551 blends use the native GPU path (`b95ad5e`).

The same saved fight measured roughly 31.0 FPS on the original browser control, 32.4 with CPU and GPU together in a worker, and 46.8 with the CPU and GE interpreter in one worker and lazy WebGPU rendering on the browser thread. Moving only the WebGPU submissions to a second worker measured about 45.0 FPS. The existing scalar Wasm backend measured 38.4 FPS. The per-operation Wasm SIMD prototype measured 45.1 FPS even though most selected operations ran on SIMD, so that particular JS-to-Wasm boundary did not improve the fight. CPU cache and VRAM accessor probes also failed to account for the major cost by themselves.

Moving list interpretation into the GE worker allowed it to run in parallel with the CPU worker, with shared RAM for the display lists, texture data, and VRAM. A first version spent guest time on host rendering waits and selected alternating display refreshes at roughly 30 FPS. Treating a host-only draw wait as host time and allowing real GE pauses to wake the PSP scheduler recovered performance. The worker code is in `a8bdb4c`.

## Verification

The compiled GE worker presented 952 frames in 16.006 seconds in the same 2× fight, for a 59.5 FPS mean and 59.9 FPS median. An earlier faster-looking capture with missing textures and HUD was rejected. The GE batch constructor had fetched textures from the process singleton instead of the worker's shared guest memory. A regression test reproduced the missing texture and mipmap bytes, and visual inspection verified the fix in combat. The worker commit had 246 passing unit checks and five passing targeted integration checks.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
