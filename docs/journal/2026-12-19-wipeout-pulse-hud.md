# Prevent clipped effects from corrupting the WipEout Pulse HUD

## Problem

After the first turn the speed, clock and music text broke into displaced fragments. This also happened on the build before the RGB565 optimization. A trace caught projected draws using a 480×272 viewport with a narrower region extending below the display. For example, a 263×300 region made the renderer discard its current attachments and extend the framebuffer beyond the LCD. The game never requested a larger viewport in these passes.

## Change and investigation

Adapt the viewport and region width comparison from [PPSSPP's size estimator](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L276-L318) to projected LCD draws. A narrower region alone cannot increase the height of that viewport. Through-mode sprites ignore the viewport. Full-width targets such as Vice City Stories' 512×320 surface and explicitly tall viewports retain their existing height handling.

## Visual comparison

Both 2× captures use the same test slot 4, rear camera and continuous acceleration through the first turn of Moa Therma White. The captures use presentation 380 of each run. Input timing and wall contacts vary slightly. Compare the lower-left digits and the speed readout.

### Before · 05474bd7

![The clock and speed labels are split into displaced fragments](images/2026-12-19-wipeout-pulse-hud/before.png)

### After

![The clock reads 0.09.8 and the speed label and energy bar are legible](images/2026-12-19-wipeout-pulse-hud/after.png)

## Verification and limits

The new regression initially returned 300 rows instead of 272. It now covers both narrow cases, through mode, a taller viewport and a full-width 320-row target. Build, 301 unit tests and 12 selected PSP graphics tests passed. The instrumented run no longer resized at the turn. It averaged 22.6 FPS in the approach and 27.9 FPS in the following ten seconds. The normal player displayed 31, 22, 30, 31, 28 and 33 FPS during a separate run with steering. The HUD remained legible on the next ramp. Short dips remain, so the game stays in the slow folder. A genuinely tall, narrow projected target with an LCD-height viewport could require a different size estimate.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
