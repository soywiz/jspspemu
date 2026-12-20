# Read a wrapped texture row across narrow framebuffer rows

## Problem

The first Festival grid in MotorStorm: Arctic Edge (Europe) reached about 21 FPS in Chrome at 2×. [PPSSPP describes 30 strips](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2503-L2511) during a self-copy. Counting texture copies showed only two per presented frame here. The dominant cost was synchronous 256 × 256 canvas readback. In one trace, 209 of 223 reads came from capturing texture gaps. Fourteen were genuine guest CPU requests.

## Change

The wrapped tap just above V=0 sampled the last row of a 512 × 512 texture. Its 2,048 contiguous bytes at `0x04197800` spanned two rows of an intact 256-wide RGBA target. The original code rejected the entire run at the first row boundary. [Jpcsp reads the guest texture as a contiguous buffer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L7982-L7995) in this linear case. Split the tap by source row, recheck memory mapping and ownership, and copy each piece from its real offset in the GPU snapshot. Unknown owners and padding retain the fallback.

## Verification and limits

- The regression initially observed one download instead of zero. It checks both GPU copies and compares the assembled row byte for byte with guest VRAM. Build, 423 unit tests, server isolation, 48 WebGPU tests and 31 PSP cases passed.
- Replaced just the wrapped-row method from the rebuilt bundle in the live test worker. At 2×, presentations rose from 132 in 6.160 s to 184 in 6.150 s. Synchronous downloads dropped from 1,055 to 92. At 1× the change went from 21.5 to 29.8 FPS and at 4× from 15.3 to 20.3 FPS. No repeating strip seams were visible. CPU reads still synchronize with the GPU.
- Switching back to 2× during a pending 4× draw triggered a separate WebGPU validation error before the driving run. Restarting also exposed an unsuffixed profile that the numbered load list could not see. Both require separate fixes.

## Screenshots

Same stationary buggy on the first Festival grid, Chrome at 2× with both workers. The clock advances between captures. The expected change is less waiting with the same image.

![Before, MotorStorm Arctic Edge starting grid](./images/2026-12-20-motorstorm-wrapped-texture-row/before.png)

![After, MotorStorm Arctic Edge starting grid](./images/2026-12-20-motorstorm-wrapped-texture-row/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
