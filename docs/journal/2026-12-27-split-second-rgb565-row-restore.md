# Keep the RGB565 rows above a draw on the GPU

## Problem

During the Airport Terminal race, a 256-pixel RGB565 target typically had rows 133–219 restored in the pending command encoder. The next draw needed rows 128–132. The renderer restored leading rows through CPU RAM, downloading the entire 272-row snapshot to access those five rows. Two later uploads then rebuilt rows 0–127 and 220–271 from RAM. A four-second Chrome trace at 4× saw each of these three uploads 70 times.

## Change

Use the existing early GPU restoration path for missing leading rows of narrow RGB565 targets. The early submission uses a separate buffer from any restore already encoded by the caller and affects only rows outside the valid interval. The CPU path still supplies ranges without a GPU snapshot.

## Verification

- The new WebGPU regression binds an RGB565 snapshot with distinct colors in three row bands. It schedules a middle-band restore, requests leading and trailing rows before submitting that encoder, and checks each host row in the result. The previous revision fails with an unexpected framebuffer download.
- The same four-second driving trace after the change recorded zero CPU uploads for the 256-pixel target. A 12-second replay at 4× presented 280 images in 12.02 seconds (23.3 FPS). The previous revision presented 230 in 12.01 seconds (19.2 FPS). Split/Second remains in the slow category.
- All 66 WebGPU edge tests, 688 unit tests and 12 server tests passed. The `gpu/commands/blend565` and `gpu/stencil/writemask` integration cases passed.
- Narrow snapshots still have a 512-pixel packed row pitch. The early restore can issue one GPU buffer copy per row when restoring such a snapshot. Profile those copies before changing frame pacing or lowering resolution.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
