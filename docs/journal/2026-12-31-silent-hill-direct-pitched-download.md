# Copy pitched RGB565 downloads directly into guest RAM

## Problem

Silent Hill Shattered Memories (ULES01352) uses TRXKICK to copy a narrow RGB565 rectangle from VRAM into RAM once per snowy-street presentation. The transfer reads 256 bytes across 256 rows at a source pitch of 2,048 bytes. The existing predictor maps the packed RGB565 render snapshot. The transfer then publishes all written source rows back to VRAM and copies the requested columns from VRAM into RAM.

## Change

Read the packed rows from the mapped snapshot and copy only the requested bytes into the RAM destination. The source rectangle must be inside one intact pending color write with the same pitch and enough written columns. The GE still invalidates the destination range after copying. The existing VRAM write remains pending for future CPU or GE access. A missing map, partial write, new overlapping write or unmatched layout uses the existing transfer path. The map is still awaited before resuming the list.

## Investigation

The December 29 revision `d3163924` boots the disc but rejects the current street state during native library binding. The same state loads on `d391ee84`, which reaches 47.52 FPS on first restore and 49.40 warm in headless WebKit at 4×. The pre-change `8d6c0396` build measured 48.71 and 50.42 FPS. Turbo measured 47.60 and 49.31 FPS on `d391ee84` versus 48.51 and 50.36 FPS on `8d6c0396`. Every run presented 297 images in 300 guest vblanks. The recent interval does not account for the difference from the older 59 FPS measurement.

The unified CPU and GE worker reached 40.98 warm FPS and presented 205 images over the same 300-vblank window. The split workers presented 297, so the game retains that layout. The direct-copy prototype reached 51.06 and 51.33 warm FPS in two split-worker launches. A separate 240-vblank trace recorded 226 direct copies and 228 transfer requests in the sampled intervals.

In a trace without the direct change, 404 sampled GE draw passes used 356.3 ms of GPU time. The passes drawing `0x04170000` and `0x0404c000` accounted for 329.2 ms of that. The 378 snapshot pack passes used 36.4 ms. Waiting for the native readback occupied 2.46 seconds of host wall time in the same trace, including queued GPU work and measured with additional timestamp-query mapping. Copying directly removes a CPU copy. The render and map dependency remains.

## Verification

The WebGPU regression checks the packed RAM bytes, pending source ownership, row padding and the result of a newer source overwrite. Its new ownership assertion failed on the previous build. All 38 standalone framebuffer cases passed with the change. Deno required access outside the sandbox to see the local GPU. An initial integration command used two fixture names that do not exist; the rerun selected the actual transfer and render-target files.

The browser and TypeScript build passed. All 1,778 unit cases and 14 local server tests passed. Six PSP fixtures covering invalid, mirrored and overlapping transfers, render-target copies, depalettization and RGB565 passed on both Wasm and the interpreter.

## Browser replays

Compared the production worker with a control that still predicts and maps each download but makes the transfer use the original VRAM path. Both reloaded the same street checkpoint in headless browsers at 4× with xBRZ, Wasm, separate CPU and GE workers, and presentation filters off.

| Browser and build, 300 guest vblanks | First FPS | Warm FPS |
| --- | ---: | ---: |
| WebKit control A | 48.48 | 50.42 |
| WebKit direct A | 49.25 | 50.49 |
| WebKit control B | 47.57 | 49.48 |
| WebKit direct B | 49.08 | 50.31 |
| Chromium control | 56.64 | 59.45 |
| Chromium direct | 56.64 | 59.45 |

Both warm WebKit comparisons and the Chromium comparison matched pixel for pixel at the final capture. The WebKit first-run captures could differ between controls. All main measurements presented 297 images. The first two warm WebKit runs without tracing had a 105–107 ms interval at vblank two with the change, compared with 50–52 ms in the two controls. A separate traced direct run measured 56 ms for that interval and recorded 224 direct copies and 226 requests in the sampled portion of its warm replay. Later intervals in both short direct runs stayed below 40 ms.

In a longer 600-vblank run, each revision loaded the checkpoint once and restored it twice more. Each replay presented 597 images. After the 60-vblank lead-in, the controls ran at 49.06–49.62 FPS and the changed build ran at 50.71–50.75 FPS. The longest interval after the lead-in was 39.72 ms on the control and 32.36 ms with the direct copy. The two warm restore spikes were 55 and 100 ms on the control and 54 and 40 ms with the change. The short-run spike difference did not repeat in the longer series. With the same GE trace on both builds, the control had warm spikes of 108 and 96 ms, and the changed build had spikes of 109 and 94 ms. The queue completion waits were 75–81 ms and began before the first pitched transfer on each affected restore. No replay reported a JavaScript dynarec compilation or a Wasm compilation failure. This does not verify installed Safari or other areas of the game. Silent Hill stays in `5. slow`.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
