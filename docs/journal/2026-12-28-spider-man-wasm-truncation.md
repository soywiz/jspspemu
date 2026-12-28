# Convert fast-path scalar truncation within Wasm blocks

## Investigation

The Spider-Man 3 combat trace repeatedly executes `TRUNC.W.S` before storing the vertex coordinates. The linked Wasm backend called the scalar JavaScript helper for each conversion because the operation updates the FCR31 cause and sticky flags. An in-range float can use Wasm truncation directly when the existing fast scalar mode is active.

## Prototype

The prototype converted values with magnitude below 2³¹ using native Wasm operations. Its FCR31 scratch word tracked the most recent inexact cause and whether any conversion since the previous publication was inexact. The worker merged them into FCR31 before another scalar helper could modify the flags and before control returned to JavaScript. The existing helper handled out-of-range values, NaNs, infinities, and other FPU modes.

## Verification

- The prototype regression compared linked code with the JavaScript path for fractional and exact inputs, invalid values, signed zero, range limits, an aliased delay-slot destination, rounding mode changes, and enabled exceptions. The original implementation called the helper three times in a case where the prototype needed one. The prototype matched the result bits and FCR31, and the 13 selected integration cases passed in all three backends.
- The Chromium prototype at 4× with xBRZ took 2,359 ms at the second-load median, compared with 2,400 ms for the one matched control second load. Both candidate windows reproduced the reference image, 378 enqueues, and 156 presentations. The first-load median was 2,626 ms against one matched 2,634 ms control window. This comparison also exercised the separate callback optimization.
- The repeat with the final code increased the first-load median from 2,606 to 2,648 ms and the second-load median from 2,365 to 2,428 ms. The [callback change](2026-12-28-spider-man-callback-scan.md) alone took 2,341 ms after reload, and the combined changes took 2,351 ms. All 16 windows matched the guest workload and final image. The production emitter retains its existing conversion helper.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
