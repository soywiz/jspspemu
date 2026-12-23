# Stream aligned command words into physical VRAM

## Problem

The second room in MediEvil Resurrection spends about 4.9% of sampled CPU worker time in address resolution. A representative frame issued 46,088 word stores into uncached VRAM, many of them in the last 576 KiB of the first bank. The GE can acquire a page while the CPU is still emitting a list.

## Change

FastMemory handles aligned word writes to the physical bank and its aliases after MMIO dispatch. All mapped scalar stores share the existing per-store ownership check and publish bounded dirty ranges. The slow insertion scan is separate from the frequent adjacent range extension. The other banks retain the EDRAM mapper.

PPSSPP's Core/MemMap.cpp at ee224a78aaec maps the base aliases to the same storage. Jpcsp's Memory.java at 00ac4d6daedd synchronizes with rendering before writes. Reusing the previous word's page ownership would miss changes between two stores.

## Investigation and verification

- The regression initially observed 32 translations for 32 first-bank stores. It now observes zero, a wait at byte 68 when the GE claims the page for one store, a single 128-byte dirty span and a translation for a mirrored write.
- Replayed 399,989 word addresses and 11 flush markers recorded in the game with clean GE pages. The first implementation barely changed the median from 15.56 to 15.12 ms. After extracting the infrequent insertion path and removing duplicate clipping, 13 alternating measured runs per version gave 15.77 ms on c097a2e1 and 13.34 ms here. All 2,463 published intervals matched.
- Build passed. Each of the default, interpreter and Wasm runs passed 632 unit checks, 12 web checks and 20 selected CPU, GE, transfer and VRAM autotests.
- Chrome with both workers, fast CPU, 4× rendering and xBRZ, slot 4 held forward for 6.5 seconds. The warm baseline presented 254 frames in 7.079 seconds (35.9 FPS). This build presented 235 in 7.103 seconds cold and 250 in 7.090 seconds warm (35.3 FPS). Both reached the next room. The trace improvement is measurable in isolation, but the game still belongs in slow.

## Remaining risk

The replay isolates clean pages. Real rendering still requires synchronization, particularly when the game reads the 64×64 depth region on alternate frames. Keep checking both GE waits and frame presentations when changing these paths.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
