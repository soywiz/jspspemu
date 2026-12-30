# Bound repeating blur reads in the Juiced 2 intro

## Problem

A trace at the European intro checkpoint, guest vblank 4502, showed about 83 primitive-triggered GE barriers per vblank. Juiced 2 draws bilinear RGB565 sprites from alternating 256-pixel-wide surfaces in VRAM. Their base addresses are 136 rows apart and each integer sprite reads about 27 rows. The conservative texture extent overlapped the adjacent surface even when the sprite's filter taps could never reach it. The existing narrow blur bound handled clamped sampling. The intro uses repeat addressing.

## Change

Use the narrow RGB565 blur bound for repeating sprites when the declared and sampled texture heights agree. Include the last texture row as a separate read when linear filtering can wrap below row zero. Check that the ordinary range and the wrapped row fit in EDRAM. Calculate the wrapped row byte length from the pixel format both when checking pending GE writes and when fetching that row from guest memory. The helper is shared by native and scaled rendering.

## Verification

The regression first reproduced the unnecessary barrier and missing wrapped-row metadata under the clamped-only condition. The updated test covers a repeating sprite that fits below the next surface, a wrap to a live render target, and a pending write immediately after a wrapped RGB565 row. The last case verifies that the CPU fallback reads the intended pixels without touching the neighboring write.

Two paired WebKit headless A/B replays at 4× used the same saved checkpoint, 140 vblanks per run, Wasm, separate emulation and GE workers, xBRZ, and no display post-processing. The control restores the clamped-only gate in the otherwise identical build. At 4×, cold throughput changed from 28.23–28.66 to 29.06–29.52 presents per second and warm throughput from 29.30–29.73 to 31.05–31.29. The worst cold interval fell from 231–255 ms to 202–205 ms. The warm p95 fell from 36.08–36.42 to 35.72–35.78 ms, but the worst warm interval rose from 47–53 to about 70 ms on the first frame after restore. The trace showed a 256×272 synchronous readback near the added warm delay. Its source and relationship to the wrapped row need separate verification.

A traced replay reduced primitive-triggered barriers from about 83 to 6 per observed vblank. A native-scale pair went from 34.81 to 38.43 presents per second warm, with a 45 to 43 ms maximum. One 4× turbo pair went from 29.88 to 31.57 warm and from 28.89 to 28.31 cold. The matching cropped images had identical hashes for each paired resolution, speed, and restore phase. There were zero executed JS dynarec regions or Wasm errors in the timed intervals. Race performance and standalone Safari still need measurement.

Production build, 1,694 unit tests and 14 server checks passed. Six targeted PSP tests passed with Wasm and the interpreter in each run, covering framebuffer transfer and texture sampling.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
