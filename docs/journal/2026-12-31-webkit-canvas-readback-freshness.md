# Refresh stale WebGPU canvas readbacks

## Problem

The [WipEout Pure color trace](2026-12-31-wipeout-pure-rgba-halfword-readback.md) returned different values when a small probe and a full download used the readback canvas in opposite orders. A synthetic worker supplied known RGBA, stencil and depth words to the same renderer. Over 144 snapshots, the stock Playwright WebKit path returned 541 incorrect values out of 552 comparisons. Several reads returned the color from the initial capability check, even though the next WebGPU command buffer used different data. Chromium passed all 552 comparisons.

## Change

The lazy readback capability check writes and reads two distinct patterns consecutively. If either comparison fails, the renderer replaces the canvas drawing buffer before each read and verifies both patterns again. A canvas that passes both checks without a reset continues through its existing read path. The probe coordinates, packed snapshot layout and PSP conversion stay the same.

Replacing the output canvas or allocating fresh uniforms did not resolve the stale source image. Transferring an image bitmap, creating a new source canvas, and resizing the source canvas each passed all synthetic comparisons. Reusing the draw texture's identity as the reset trigger missed one stale read. Limiting the replacement canvas to the requested area also passed the synthetic checks and measured 36.79 warm FPS in WipEout against 36.83 FPS with a fixed-width reset.

## Verification

- The new GPU unit test failed on the original code at the missing reset. All 297 focused GPU cases, 38 GPU restore cases and the production build passed with the fix. The full unit run passed all 1,778 cases. The five selected PSP fixtures for display, GE queues, render targets and pixel coverage passed with Wasm and the interpreter.
- The production code passed all 552 synthetic comparisons in both Playwright WebKit and Chromium. Only WebKit selected the reset. On the European WipEout grid checkpoint at 4× with xBRZ, 268 partial and full color comparisons matched across both read orders.
- WipEout presented 356 frames per 360-VBlank run. Warm WebKit throughput was 35.73 and 36.83 FPS with the fix, compared with 36.96 FPS in the control. Chromium measured 46.62 against 47.16 FPS. The same 4× MediEvil replay stayed at 59.21 FPS warm, with a worst interval of 19.58 ms compared with 20.22 ms. Both games reported zero JavaScript dynarec compilations and zero Wasm failures.
- The preceding full Wasm run finished at 834 of 834 PSP and integration cases. The full interpreter run had passed its unit phase and was still in integration when this note was written.

The corrected readback still waits for the GPU. WipEout remains below full speed at 4×. The browser runs used headless Playwright WebKit and Chromium on macOS.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
