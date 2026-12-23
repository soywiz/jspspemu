# Retain a full chase scene of projected GE patches

## Reproduction

In Pursuit Force Extreme Justice, loading COMMANDER and allowing the wedding video to finish at normal speed reached the first chase. An earlier fast-forward run had stopped on a black screen. This run establishes a playable path but does not explain that earlier stall. Saved slots 2 before the wedding, 3 in the chase introduction and 4 on the road with the first objective visible.

## Evidence and change

The slot 4 replay in Chrome with WebGPU at 4× presented 4.5 FPS and advanced 9.1 vblanks per second. The CPU worker spent 85% of profiler samples waiting. The GE worker spent 25.6% in lerpPosition alone. Changing curve arithmetic would risk the fixed-point behavior documented in PPSSPP ee224a78 GPU/Common/SplineCommon.cpp.

The existing [mesh cache](2026-12-21-projected-patch-cache.md) hit only 22,678 of 61,406 calls. Of the 38,728 misses, 38,058 repeated a previous key. A temporary 12 MiB and 1024 entry probe retained 749 meshes at 4,779,768 bytes and saw no repeat misses in 345,086 calls. An 8 MiB limit with 1024 entries covers this working set. The cache grows on demand. This changes neither tessellation nor the byte comparison guarding hash collisions.

## Verification

A 750-mesh mixed-density regression initially failed on the second sweep. After raising the two limits, the build passed 647 unit tests, 12 player/server tests and all 14 enabled PSP primitive cases including Bézier and spline. Replaying the same slot and settings gave 9.5 FPS over 4.1 seconds and 10.0 FPS over 4.2 seconds. Geometry and input are unchanged.

## Remaining risks

Up to 4 MiB more geometry may be retained per GPU. The chase remains slow. Clipping and pixel readbacks became the largest remaining sampled costs. The normal-speed wedding retest merits a slow classification, not a perfect rating.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
