# Keep destination alpha current through the first turn in WipEout Pure

## Problem

The [sprite batching change](2026-12-20-wipeout-pure-sprites.md) helped the starting grid. Driving past the first bend still dropped to 6–8 FPS. A 4,010-index strip added source RGB multiplied by the destination alpha to the current color. Per-triangle feedback issued over 8,000 copies per second. The next CPU depth read waited for the GPU queue.

## Investigation and change

A read-only stencil snapshot could not help. The trace showed `STST=ff0401`, `SOP=020000` and no write protection. Each depth pass replaces the stencil with 4, so overlapping triangles need to observe the new value immediately. The guarded read-only experiment stayed at 7 FPS.

In fast mode, seed the host color attachment's alpha from the live stencil in one scissored GPU pass. WebGPU can then add RGB with the destination alpha factor while the shader writes the reference to alpha after the PSP source alpha test. The stencil attachment remains authoritative for tests and VRAM transfers. Depth and stencil failures leave both values untouched. PPSSPP's `GPU/Common/GPUStateUtils.cpp` uses a uniform alpha for stencil replacement. Jpcsp's `RendererTemplate.java` handles stencil replacement and destination factors in its software renderer.

The new path requires RGBA8888, additive destination alpha with a fixed white destination factor, keep on both failures, replace on pass and unmasked writes. Precise mode keeps the integer equation. Native normalized multiplication can round differently from the GE, especially with repeated overlaps.

## Verification

Loaded the same isolated slot 5 at 2×, held Cross for 11.4 seconds, tapped Right for 380 ms and held Cross for another 7.3 seconds. On guest seconds 338–346 the instrumented build went from 6.73 FPS at 38.8% speed to 27.22 FPS at 97.4%. A separate capture run with the final code measured 27.01 FPS at 96.7%. The pictures show the first presentation using that strip on each run. Input is timed by the host, so the exact positions and race clocks differ slightly.

| Before | After |
| --- | --- |
| ![FEISAR entering the turn with a separate copy for each triangle](images/2026-12-20-wipeout-pure-turn/before.png) | ![The same turn with native destination alpha and the lit track intact](images/2026-12-20-wipeout-pure-turn/after.png) |

Two regressions failed before the change. The state test now checks the native factors, write mask, precise fallback and unsafe combinations. The WebGPU test draws red with stencil 64, then overlapping green rectangles replacing stencil with 4. It obtains green 64 outside the overlap and 68 inside, with two feedback copies in precise mode and zero in fast mode. The build, 336 unit tests, server check, 15 PSP graphics cases and 24 standalone WebGPU checks passed.

In the production build the counter showed 27 FPS near the bend and 39–48 in the tunnel. Acceleration and steering worked after touching the wall. Moved the European game from `0. no-boot` to `ingame` without overwriting an existing file. Only part of the first lap was tested. This is separate from WipEout Pulse.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
