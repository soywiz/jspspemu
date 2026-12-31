# Verify WipEout Pulse startup and the opening of Moa Therma

## Reproduction

Booted the European retail CHD (`UCES00465`) in a fresh headless WebKit origin on macOS, with a blank local Memory Stick. The game passed the publisher splash and accepted and saved a new profile through the normal PSP savedata dialog. The profile test used local storage without a Dropbox mount. Started the campaign's Moa Therma White race with the Assegai ship and captured an in-game checkpoint at guest VBlank 5,461 on the starting grid.

Each measurement restores that local checkpoint and advances 420 guest VBlanks while holding acceleration and sending three steering inputs. The first restore runs in a fresh browser session after boot. The second runs in the same session and keeps the compiled CPU and graphics code. The run covers the countdown and first section of the race, including the first bend. It does not cover a full lap. All passes used Wasm, 4× Apple WebGPU, xBRZ, a device pixel ratio of 1, and no display post-processing.

## Split-worker results

| Engine and speed mode | First restore FPS | Warm FPS | Longest interval first / warm |
| --- | ---: | ---: | ---: |
| WebKit, normal | 56.88 | 59.63 | 149.80 / 20.48 ms |
| Chromium, normal | 58.93 | 59.68 | 109.81 / 19.40 ms |
| WebKit, turbo | 61.30 | 93.38 | 125.16 / 20.02 ms |
| Chromium, turbo | 100.47 | 113.68 | 113.03 / 16.99 ms |

FPS is computed from presented frames and elapsed wall time. Every split-worker replay presented 415–418 frames and recorded zero JavaScript dynarec compilations and zero Wasm failures. In the first WebKit turbo replay, some additional 40–73 ms intervals appeared after the countdown. They were absent in the warm pass.

## Automatic worker selection

Repeated the turbo comparison with two unforced launches around one forced shared-worker launch in each engine. Verified the worker script requests before restoring the checkpoint. Automatic created both the CPU and GE workers on both browsers. The forced shared layout created only the emulation worker for these two roles.

| Engine and layout | First restore FPS | Warm FPS | Longest warm interval |
| --- | ---: | ---: | ---: |
| WebKit, automatic | 79.12–81.88 | 89.25–91.17 | 19.90–20.64 ms |
| WebKit, shared | 58.56 | 61.90 | 28.42 ms |
| Chromium, automatic | 101.39–101.86 | 114.03–114.42 | 19.30–19.32 ms |
| Chromium, shared | 68.83 | 72.32 | 38.48 ms |

All automatic and shared passes presented 417–418 frames with zero JavaScript dynarec compilations and zero Wasm failures. The measured gain in warmed throughput and frame cadence supports keeping Pulse on split workers in automatic mode. Cold results varied more on WebKit, with the largest single interval of 158.56 ms under automatic. The tests cover desktop macOS graphics hardware. Physical iPhone performance, a populated Dropbox Memory Stick, and later race sections remain unverified in this run.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
