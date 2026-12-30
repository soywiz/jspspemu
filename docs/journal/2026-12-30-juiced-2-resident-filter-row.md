# Preserve WebGPU filter rows through overlapping VRAM writes

## Problem

A wrapped bilinear sample in the Juiced 2 intro downloaded a whole 256×272 RGB565 snapshot synchronously to read its last texture row. The [previous sprite footprint change](2026-12-30-juiced-2-repeating-blur-rows.md) exposed this path. The call stack led from `captureFilterGaps` to `storeColor` through guest memory. An ownership probe found that all 512 bytes of the required row were still resident in the original snapshot. Another draw had overwritten rows in the middle of the same snapshot. The filter-row lookup used the validity of the entire write and rejected the surviving row.

## Change

Keep the fast path for an untouched write. When a snapshot has been partially superseded, look up the remaining owned bytes of the filter tap. Copy only whole pixels still owned by that snapshot and check the owner again at the next run. The same row can include pixels from an overlapping render target. Unresolved gaps retain the existing guest memory fallback.

## Verification

The new regression failed before the change with one texture-capture download. It verifies zero downloads after an overlap outside the filter row and a later draw over half of that row. It checks every wrapped pixel and keeps both captured versions live until after the second draw. All 289 focused GPU unit cases passed.

Paired WebKit headless replays use the same European intro checkpoint, 140 vblanks per run, Wasm, separate emulation and GE workers, 4× and xBRZ. The control restores the original whole-write check in the otherwise identical bundle. Two warm controls measured 30.98–31.81 presents per second. The fix measured 56.18–56.72. Warm p95 frame interval fell from 34.74–36.20 to 20.54–20.76 ms and the maximum fell from 69.36–69.92 to 33.24–35.08 ms. Cold throughput rose from 29.90–30.46 to 51.47–51.53. The first cold interval still reached 173–196 ms. The traces show concurrent Wasm compilation and the first large GE draw submission near that interval.

Over two 100-vblank traced runs, the 196 filter-triggered 256×272 reads took 2.36 seconds in the control. The fix recorded zero reads of that kind. A separate 512×544 read used by the guest still occurred. Both warm candidate images matched both warm controls bit for bit in the game area. The two cold candidates matched the second cold control exactly. The first cold control differed from the second control in 0.30% of the cropped pixels. A 100-vblank Chrome headless replay of the fixed scene reached 59.48 presents per second warm. Every timed run used Wasm with zero JS dynarec entries and zero Wasm errors.

In a separate 4× WebKit turbo pair, warm throughput rose from 31.70 to 56.38 presents per second and the game area matched pixel for pixel in both restore phases. The measurements cover the intro. Playable race performance and standalone Safari still need verification.

The production build, 1,698 unit tests and 14 server checks passed on `5a0ebeeb` with the fix. Six PSP integration cases for filtering, texture sampling and pixel transfers passed with both Wasm and the interpreter.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
