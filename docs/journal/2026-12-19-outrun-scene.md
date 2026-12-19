# Retain the cleared OutRun scene during its reflection passes

## Problem and investigation

The two-plane cache introduced for [WipEout Pulse](2026-12-19-wipeout-pulse-turn.md) regressed OutRun 2006. The HUD still updated, but only a black background remained. The previous build at `e727730a` showed the road. Turning off face culling, lighting or fog in diagnostic builds did not help. Disabling the depth test exposed the scene with incorrect occlusion.

A trace showed the game clearing depth to zero at `0x04088000` and using two more views at `0x040d8000` with 64- and 128-pixel strides. When the main scene resumed, its depth plane had been evicted and reset to 65535. The greater-or-equal test then rejected the scene.

## Change and comparison

Keep two spare depth surfaces in recency order in addition to the active one. They are allocated on demand. A fourth simultaneous view can still evict the oldest. The cache keeps views with different strides separate and does not implement general depth aliasing.

Both images are the third presentation from the same isolated slot 1 in Sólo conducir at 2×, at 3.023 seconds before acceleration.

### Before · d2eabeb1

![The timer and speedometer are visible over black with no car or road](images/2026-12-19-outrun-scene/before.png)

### After

![The blue car, starter, buildings and road are visible behind the HUD](images/2026-12-19-outrun-scene/after.png)

## Verification

The extended WebGPU test read 65535 instead of 30001 before the fix. All three restore tests, build, 301 unit tests and 12 selected PSP graphics tests passed. Rechecked the WipEout turn with the same build. Both tracks are visible. OutRun still downloads the small reflection targets repeatedly and runs around 10–12 FPS.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
