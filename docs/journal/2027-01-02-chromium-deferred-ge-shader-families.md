# Defer Chromium GE shader families at startup

## Problem

Midnight Club L.A. Remix stalled for more than a second when Chrome first rendered a race with uncached GE shaders at 4×. Keeping the general GE shader for the entire replay reduced the startup stall, but lowered sustained performance by about 6 FPS.

## Change

Chromium uses the general GE shader during the first eight presentations for draws that would otherwise compile a mesh or sprite family pipeline. Subsequent cache misses use the general pipeline with the same fixed-function state while one specialized pipeline compiles asynchronously. The ready pipeline takes over on the next matching draw. A failed compilation keeps using the general pipeline for that state. Texture-plane draws retain their existing pipeline path.

## Verification

- Replayed the same Midnight Club quick-race snapshot from fresh Chrome 159 processes with split workers and on-demand Wasm compilation. Each 240-VBlank fast-forward run at 4× used a different, unreachable WGSL branch to avoid reusing persistent shader caches. The two synchronous controls peaked at 1,109.7 and 1,118.6 ms. The eight- and 32-presentation prototypes peaked at 708.0 and 693.8 ms. The bundled implementation peaked at 692.0 ms and reached VBlank 60 in 2,288.8 ms, compared with 2,684–2,695 ms for the controls. All five runs presented 238 frames in the measured interval and produced byte-identical final captures. The worst interval after the third VBlank in the bundled run was 50.7 ms.
- At normal speed with xBRZ and no cache-busting branch, the 360-VBlank eight-presentation prototype repeated at 56.16 FPS, compared with 55.48–56.00 FPS for the synchronous controls and 56.49 FPS for the 32-presentation prototype. The eight-presentation prototype ran faster on the first pass, at 49.18 versus 47.73 FPS. These measurements favored switching after eight presentations.
- In the production build at 4×, the longer 600-VBlank Midnight Club replay averaged 50.74 FPS on the first pass and 54.38 on the repeat, with respective peaks of 154.7 and 24.1 ms. The 660-VBlank WipEout Pulse replay averaged 58.44 FPS with a 209.3 ms peak. The 600-VBlank WipEout Pure replay averaged 57.68 FPS with a 308.1 ms peak. The browser reported zero JavaScript compilations or Wasm errors in these runs.
- The browser shader profiler recorded 26 asynchronous base mesh compilations and nine asynchronous base sprite compilations in the production build. Each took less than 20 ms, including the time awaiting its promise. This measures pipeline creation separately from the time between presentations.
- The new regression test failed before the change and passed afterward. `npm run build`, the 1,850 unit tests, 15 web/server tests, and five Wasm GPU integration cases passed. The integration cases cover rectangles, continuations, triangle strips, line strips, and 32-bit indices. Chrome verification exercised the changed browser path.

The uncached Midnight Club startup and the WipEout Pure sample still exceed the 250 ms budget. Midnight Club remains below 55 FPS on the longer repeat.

## Execution metadata

- Date: 2027-01-02
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
