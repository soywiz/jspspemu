# Defer VRAM payload preparation for shared GE stall updates

## Problem

WipEout Pure's Vineta K grid replay frequently advances the GE stall while the current list is being decoded or drawn. The CPU client collected GPU translation and pending CPU VRAM writes into a message payload before trying the shared mailbox. A clean shared update still drained an empty array, created its replacement and produced a payload.

## Change

Try the existing clean mailbox paths before collecting VRAM ranges. A forwarded update still requires the same list and translation. When CPU writes are pending, collect and publish them through the draw mailbox or the ordered port as before. Sequence numbers, guest return codes and interruption behavior are unchanged.

## Verification

The regression on the previous build found three range collections after one ordered update and two clean shared updates. It now expects one collection, checks that a dirty update publishes its VRAM range and exercises a clean update on the WebKit decoder mailbox.

In the headless WebKit 4× replay, the first same-worker comparison reached 33.93–35.46 FPS with deferred payload preparation and 33.32–35.74 FPS on repeated controls. A separate prototype cached the last shared decoder address to try a compare-and-exchange before loading the word. Its hint succeeded on 69,350 of 70,427 accepted decoder updates in one replay. Its uninstrumented warmed replays reached 33.92 and 36.45 FPS, in the range of neighboring controls. The decoder hint was left outside production.

| Headless engine, 300-vblank replay | Stock payloads | Deferred payloads | Stock and deferred stall calls |
| --- | ---: | ---: | ---: |
| WebKit | 107,926 | 6,619 | 105,809 |
| Chrome | 108,048 | 9,942 | 105,867 |

The counted WebKit pair reached 36.77 and 36.63 FPS, respectively. The counted Chrome pair reached 46.61 and 46.60 FPS. Both paths presented 296 frames per replay and reported zero JavaScript dynarec compilations and zero Wasm failures. One WebKit candidate pass included a 143 ms interval. Earlier and later candidates had maxima of 41–43 ms, within the variation of the controls. Final capture fingerprints also varied between control replays. The measured improvement is the number of payloads prepared. The route remains below 60 FPS in both engines.

On the production bundle, repeat restores reached 36.36 FPS in headless WebKit and 47.37 FPS in headless Chrome. Both presented 296 frames per pass, with zero JavaScript dynarec compilations and zero Wasm failures. The production build passed, along with all 1,712 unit tests, 14 server checks, and seven PSP fixtures for GE display-list state and signals on each of Wasm and the interpreter.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
