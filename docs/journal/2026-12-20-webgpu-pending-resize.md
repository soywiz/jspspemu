# Change WebGPU canvas size after the active transfer

## Problem

Switching MotorStorm: Arctic Edge from 4× back to 2× during the first Festival race stopped both workers. Chrome rejected the 2048 × 1088 copy into a 1024 × 544 drawing buffer. The OffscreenCanvas resized immediately while the attachments were still in use by a transfer waiting for a GPU fence. Deferring only attachment recreation to the next render was too late. Clipping the copy would also show the wrong quadrant.

## Change

Keep the most recent requested size separate from the active size and report the requested dimensions to the settings UI. Once the transfer settles, apply the canvas and attachment sizes together before handling any redraw request. Leave the synchronous idle path in place.

## Verification and limits

- A pending-transfer regression first saw a 1024-wide destination while the source still needed 2048 pixels. It now checks two queued requests and a single resize before redraw. Build, 424 unit tests, server isolation, 48 WebGPU cases and 31 PSP cases passed.
- Applied the rebuilt setter, getter and transfer method to the running Chrome test worker. Twice requested 4×, 2×, 4×, 1×, 4×, 2×, 4× and 2× during pending draws. All 16 preserved the active width until completion, the size pairs matched afterwards and no WebGPU errors appeared. The game presented 113 frames in 3.82 seconds after the first sequence and returned to 30 FPS on the grid after the second. Before those switches the rebuilt wrapped-row path sustained 249 frames over 8.31 seconds of driving at 2×.
- The resize still rebuilds attachments and can incur a short pause. Other GPU drivers and simultaneous device loss remain untested.

## Screenshots

First Festival grid, stationary buggy, after reducing 4× to 2× during a pending transfer. Before, the validation dialog replaces the game. After a race restart, the same transition leaves the camera and HUD visible.

![Before, MotorStorm after switching from 4× to 2×](./images/2026-12-20-webgpu-pending-resize/before.png)

![After, MotorStorm after switching from 4× to 2×](./images/2026-12-20-webgpu-pending-resize/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
