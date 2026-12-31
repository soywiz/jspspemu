# Restore scaled RGB565 surfaces from native PSP pixels

## Investigation

The Silent Hill Shattered Memories (ULES01352) street save could stall near the second vblank after a warm restore. The trace showed an early WebGPU queue fence and several `uploadColorRows` calls before the first pitched download. The restored display preview alone expanded 480 × 272 RGB565 pixels to RGBA at 4× and spent 7–11 ms in the upload callback. On one warm restore, ordinary RGB565 uploads spent 17 ms on the LCD surface and 38 ms on the offscreen target before the game reached its transfer.

The preview-only trial reduced the restore work but did not consistently remove the early spike. Skipping the preview in isolation did not improve the request-to-vblank-60 interval consistently. Reusing the framebuffer's pipeline objects produced a mixed result and its browser trace did not justify adding a cache. Allowing three restored frames to share a queue fence left the spikes in place. Waiting for the queue before replying to the restored display reduced some first-frame intervals but added time to loading. The first drain experiment referenced the wrong object in the browser harness and timed out. Calling the queue on the driver fixed the harness. Staging a known transfer shape immediately after restore also gave mixed results.

The prototype that uploaded native RGB565 to both the preview and the ordinary draw targets produced 26–28 ms maximum intervals on two repeat restores. The short uninstrumented control launches recorded repeat peaks of 98–103 ms with the same save and inputs. It also improved total time from the restore request through 60 guest vblanks in the warm runs.

## Change

Keep large, aligned RGB565 uploads at native size until the existing WebGPU compute pass expands them into the destination texture. Pack rows without the guest framebuffer padding and use the early-restore buffers for a separate submission. This preserves the order of the old queue upload relative to the pending draw encoder and keeps those writes away from the inline restore buffers. The preview uses the same conversion directed at the scratch surface. The other pixel formats, 1× rendering, small uploads, and unsupported layouts keep their current paths. [WebGPU queue operations](https://www.w3.org/TR/webgpu/#gpuqueue)

## Verification

The new WebGPU case draws from a pitched RGB565 target and restores a preview after changing the source in RAM. It checks bytes uploaded, the expanded pixels and separation between the preview and draw target. The original code uploaded 393,216 bytes for the test rectangle instead of 12,288 and failed the new assertion. The change passed all 39 framebuffer cases, all 1,778 unit cases, the 14 local server tests and the web build. Six PSP fixtures for invalid, mirrored and overlapping block transfers, framebuffer copies, depalettization and RGB565 passed on each of Wasm and the interpreter.

## Browser comparisons

The control disabled only the native RGB565 upload branch in the production GPU worker. Replayed 120 guest vblanks from the same street checkpoint in headless browsers at 4× with xBRZ, Wasm, separate CPU and GE workers, and presentation filters off. Each replay presented 117 images. Each first restore was followed by two repeat restores in the same browser session.

| Browser and build | First maximum interval | Repeat maximum interval | Repeat FPS |
| --- | ---: | ---: | ---: |
| WebKit control A | 118 ms | 102 and 102 ms | 49.61–49.93 |
| WebKit change A | 110 ms | 36 and 37 ms | 51.28–51.78 |
| WebKit control B | 120 ms | 107 and 97 ms | 49.58–49.81 |
| WebKit change B | 114 ms | 30 and 39 ms | 50.99–51.24 |
| Chromium control | 153 ms | 44 and 38 ms | 58.74 |
| Chromium change | 140 ms | 32 and 32 ms | 58.72–58.75 |

On the WebKit repeats, time from the restore request through vblank 60 fell from 1,266–1,292 ms to 1,179–1,209 ms. The production trace recorded a 0.62 ms first preview upload. The subsequent ordinary RGB565 upload callbacks in the opening of the three traced runs were below the 0.5 ms recording threshold. These timings describe CPU callbacks and exclude GPU execution.

All repeat captures matched their controls pixel for pixel in both engines. One pair of first WebKit captures differed by the same 21,176 pixels as its corresponding controls. The Chromium first captures differed by 61 pixels. A separate 140-vblank WebKit replay of MediEvil's playable crypt at 4× and native-size textures presented 138 images and reached 58.95 FPS warm in the control and 58.97 FPS with the change. Its repeat captures also matched. These tests reported zero JavaScript dynarec compilations and zero Wasm compilation failures.

The 600-vblank WebKit replays presented 597 images each. After the 60-vblank lead-in, the change reached 50.31–50.54 FPS, with maximum intervals of 31–32 ms. The two controls measured 48.96 and 50.61 FPS. One control included a later 202 ms interval, so this run does not establish a sustained throughput gain. Silent Hill remains in `5. slow`. Installed Safari and later areas remain unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
