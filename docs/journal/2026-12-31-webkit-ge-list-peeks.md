# Let WebKit yield while checking GE list status

## Investigation

Replayed the same 360-vblank driving route in Driver 76 from guest vblank 9,626. The run used the European CHD, a Wasm CPU with separate compiler and GE workers, 4× Apple WebGPU and xBRZ textures. The game presented 358 images per replay. The 1× and 4× comparisons used the same route, inputs and texture settings.

With CPU sampling drained at vblank boundaries, the warm 4× WebKit replay took 6.97 s. It issued about 9,300 list peeks. More than 400 calls took at least 1 ms and spent 1.59 s combined in the synchronous client. The roughly 2.5 s sampled estimate for all peeks includes time waiting for the GE worker. It overlaps Wasm dispatch and rendering. The warm compiler recorded only 21 emissions and 21 module compilations with 8.3 ms and 6.1 ms of cumulative elapsed time, respectively. Lowering the scale from 4× to 1× increased the warm rate by about 3 FPS in the separately instrumented comparison. The first cold vblank overlapped over 110 Wasm compiler requests, and the next also overlapped first-use graphics work. These are separate sources of delay.

Two renderer trials left warmed timings in the existing range. One skipped GE batch flush calls when the buffer was empty and there was no cached texture check to clear. The other reused a calculated WebGPU color target and render height between the target check and selection. Chromium stayed at about 63 FPS for both. Both trials were discarded.

## Change

For a scheduled WebKit CPU worker, send `sceGeListSync(Peek)` through the existing ordered asynchronous GE request. Keep guest dispatch paused at the syscall until the GE replies with its current status and then resume the caller. Interrupt handlers, preserved register scopes and suspended dispatch keep the synchronous path. Chromium and the local GE use their existing paths. The GE request still calls the same list status function in either case.

The prototype reached 56.4–58.8 FPS after warming up in headless WebKit, up from 51.8 FPS in both control runs. All windows presented 358 images. The first restored window still had cold outliers. The browser comparison uses Playwright WebKit on macOS and does not measure the installed Safari application.

## Verification

| Replay | Cold FPS, control / change | Warm FPS, control / change |
| --- | ---: | ---: |
| Driver 76, WebKit, normal | 50.3–50.6 / 52.8–53.1 | 50.5–51.9 / 59.2–59.7 |
| Driver 76, WebKit, turbo | 49.3–51.1 / 51.6–53.3 | 51.4–52.6 / 58.8–59.2 |
| Driver 76, Chromium, normal | 57.1 / 57.3 | 63.0 / 62.7 |
| MediEvil Crypt, WebKit, normal | 54.2–54.8 / 54.0–54.4 | 58.9–59.0 / 59.0 |

The warm 95th-percentile vblank interval in Driver 76 fell from 23.7–24.0 ms to 19.5–19.6 ms at normal speed. The longest interval in the cold runs was still about 179 ms. The final game crops matched exactly in all four cold WebKit runs at normal speed. Warm crops differed by at most 0.36% from the first control, including differences between the two controls. The MediEvil runs restored the same Crypt checkpoint at 4× with native textures and presented 138 images in each 140-vblank window. Both games reported zero generated JavaScript regions and zero Wasm failures in the tested windows.

The new WebKit list-peek case failed with the asynchronous branch removed and passed with the fix. The test also covers Chromium and inline or omitted yield flags. The build, 1,770 unit tests, 14 local server tests, and eight selected PSP GE cases in each of Wasm and the interpreter passed.

A save after 360 vblanks wrote 38.1 MB to the local Memory Stick. Loading it resumed from guest vblank 9,986 and the replay continued to 10,076. Saving 40 vblanks after restoring the original checkpoint failed on both the control and the new build. The serializer rejected a host callback at `emulator/display/vblank/callbacks/2`. Wasm resume profiling installs host vblank listeners for up to 240 vblanks after a restore. Their presence in the serialized display state needs a separate fix.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
