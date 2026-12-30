# Keep forward GE stall updates shared during WebKit decoding

## Problem

WipEout Pure's grid replay sends frequent stall address updates while its Graphics Engine list is decoding. Even when the CPU can publish the address through shared memory, the original protocol waits for the GE worker's acknowledgement on each update. The earlier trial removed those acknowledgements and increased ordered port traffic. Its warmed replay slowed from 35.73 to 32.28 FPS.

## Change

While WebKit decodes the current list, the GE worker opens a shared word for the stall address and acknowledges the first ordered request. The CPU can then move the same list's address forward if its EDRAM translation is unchanged and it has no writes to publish. The GE consumes the latest address and keeps a bounded poll at a stall, within the existing deadline for the decode burst. END closes the shared word before callbacks or list handoff. A render barrier consumes the address and opens the existing draw path. Release, backward updates, different lists and writes still use the existing ordered fallback or draw path.

The decoder shortcut is specific to WebKit. The cross-engine prototype showed similar throughput in Chromium, where the original path already performed well.

## Investigation

On the European Vineta K FEISAR save at guest vblank 4,283, the profiled 420-vblank WebKit run cut ordered stall requests from 9,277 to 5,371 in the repeat. About 103,000 stall updates completed through the decoder word. CPU wait time in stall requests fell by approximately 1.53 seconds, while waiting for VRAM reads increased by 1.72 seconds. The candidate reached 35.85 and 35.16 FPS on first and repeated restore, up from 30.82 and 34.58 FPS.

In an uninstrumented 600-vblank pair, WebKit moved from 32.61 to 35.85 FPS on first restore and from 36.76 to 35.99 FPS on repeat. The warmed p95 interval improved from 34.70 to 32.56 ms and its maximum from 58.78 to 43.72 ms. The two WebKit capture files at the end of the first replay had identical SHA-256 digests. The same prototype in Chromium moved from 45.57 to 45.85 FPS on first restore and from 46.70 to 47.67 FPS on repeat.

A separate 300-vblank WebKit trace tested the cost of publishing the pending VRAM page table. Complete half-second samples contained about 17,600–17,800 publications per replay and 61 ms total publication time. Building the table consumed about 38 ms, with the remaining time in shared page checks and stores. The publication loop stayed unchanged.

## Verification

The regression fails with the decoder word disabled. It exercises two forward updates, rejects a backward address and a release, and checks that a completed list rejects later updates. The transfer to the draw mailbox is also covered with and without a subsequent ordered command.

The final comparison used main at `4ba3685f` and advanced 480 vblanks per replay with identical inputs. Both engines ran headless with 4× Apple WebGPU, xBRZ textures, a device pixel ratio of 1, dedicated Wasm and GE workers, and post-processing disabled.

| Engine and build | First restore FPS | Repeated restore FPS | Repeated p95 vblank interval | Longest repeated vblank interval |
| --- | ---: | ---: | ---: | ---: |
| WebKit control | 25.54 | 30.10 | 47.84 ms | 90.04 ms |
| WebKit candidate | 35.82 | 32.96 | 37.78 ms | 90.36 ms |
| Chromium control | 43.30 | 46.19 | 27.34 ms | 40.45 ms |
| Chromium candidate | 42.57 | 46.72 | 26.68 ms | 36.80 ms |

Each final replay presented 476 frames, with zero generated JavaScript regions and zero Wasm failures. The end captures from the first WebKit replays again had identical file digests. The two uninstrumented WebKit controls differed in absolute speed. The first-restore gain appeared in both, while the warmed result and longest gap varied. The game remains below full speed at 4×. This comparison used headless WebKit, with installed Safari verification still open for this change.

The production build, 1,628 unit tests, 14 server checks and all 22 selected GE display-list and signal PSP autotests with Wasm passed.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
