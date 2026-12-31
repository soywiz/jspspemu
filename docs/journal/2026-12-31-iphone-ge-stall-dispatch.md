# Measure GE stall dispatch on the physical iPhone

## Problem

After [the shared command mailbox change](2026-12-31-webkit-shared-ge-commands.md), GE stall updates still occupied much of the CPU worker's elapsed time in WipEout Pulse. We measured the receiver's service time separately from the delay before it started.

## Physical-device replay

Safari on an iPhone 16e replayed the same 120 guest VBlanks from VBlank 5461 of WipEout Pulse UCES00465. Each variant booted the same European game and restored the same checkpoint twice. Rendering used split WebGPU and Wasm at 4× with FSR, FXAA and GPU timestamp collection off. The remaining probes measured at the CPU wait, the GE handler entry, and the shared reply. Each replay presented 114 or 115 frames. Every trial reported zero JavaScript dynarec compilations and zero Wasm compilation errors.

| Variant | First and repeated FPS | Longest repeated guest VBlank interval | Repeated blocking stall requests | Repeated time waiting for stall handler entry |
| --- | ---: | ---: | ---: | ---: |
| Shared command control | 17.9 / 20.8 | 84.7 ms | 1,845 | 4,081.4 ms |
| Open a stall window during an already active draw | 16.0 / 13.8 | 163.4 ms | 2,276 | 6,300.9 ms |
| Keep the decode window open at a confirmed guest stall | 11.9 / 14.5 | 204.7 ms | 498 | 6,103.0 ms |
| Keep the window open and notify only on the first update | 11.6 / 14.9 | 183.7 ms | 678 | 6,092.9 ms |

The warm control spent 4,120.7 ms waiting for blocking stall calls. The GE spent 9.7 ms between handler entry and reply. The CPU spent another 30.5 ms between reply and resuming. No warm control stall entered the handler with a draw pending, and one did in the first run. Opening a draw window at handler entry therefore targeted a rare case in this capture.

Keeping the forward-update window open while the GE was parked cut the number of blocking requests. Both parked variants increased aggregate wait time in this run. The coalesced variant called the atomic wake 1,662 times on the repeat. Its remaining requests still took more than six seconds to enter the handler. Time before entry can include both browser dispatch and earlier renderer work. These single paired samples per variant are sufficient to reject the tested configurations for this route, with device scheduling and thermal variance still uncontrolled. The experimental paths stayed outside the shipped build.

## Unified worker comparison

A separate headless WebKit replay used the same checkpoint over 300 guest VBlanks in a unified worker at 4×. The control reported 271 and 292 presentations at 53.0 and 58.3 FPS. The scratch variant reused the split GE worker's geometry and context-page leases and published completed rasterized VRAM writes before continuing the GE. It reported 264 and 293 presentations at 51.5 and 58.5 FPS. Neither replay saw any scanout rejection from format or intervening CPU writes. The warm control found no matching target on 15 calls and saw no new image on 3,501 calls. The resident variant did not improve steady-state throughput. The higher presentation rate on the Mac does not explain the earlier physical-iPhone unified replay's low visible-frame count.

## Verification

- Built the current sources and kept the measurement patches in temporary QA assets.
- All hardware trials reached guest VBlank 5581, and all headless trials reached VBlank 5761.
- The normal scoped preview reopened in Safari and reported entry to the interactive race after the last capture.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
