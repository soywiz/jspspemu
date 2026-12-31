# Carry recent Wasm regions through a worker layout change

## Problem and change

Changing an execution setting captures an in-memory checkpoint and starts a fresh worker. The Wasm guest state survived but the temporary checkpoint had no code profile, so the new compiler had to rediscover recently executed regions. Include the same bounded optional region profile used by portable saves. A fresh Wasm worker can submit it while preparing the checkpoint. The existing publication step checks the words against restored guest RAM. As before, only numbered slots start a local profile lookup or recording. The temporary checkpoint does not use a save slot or a Dropbox upload.

## Verification

The regression warms one block in the source runtime, captures the temporary state and restores it in a fresh runtime. It verifies that the new worker is offered the expected region, the region runs natively and produces the expected guest result, and neither runtime gains a save slot. Before the change the test observed zero optional regions. All 61 focused save-state tests passed with the change. The web build, 1,791 unit tests, and 14 local server tests passed. Six selected PSP cases passed in both Wasm and the interpreter, covering delay slots, instruction cache, memory access, VFPU prefixes, VBlank wakeups and WebGPU primitives. The full non-network Wasm integration run was still in progress at publication.

In both headless WebKit and Chromium, the bundled Lights demo resumed through changes of CPU backend and graphics worker layout. The check also verified recovery from a simulated worker startup failure and remembered the selected layout after reload.

## Browser replay

Restored the European Pulse Moa Therma checkpoint and ran 220 guest VBlanks at 4× Apple WebGPU and xBRZ. Used the normal Settings UI to switch from automatic (split) to a shared CPU and GE worker with the Wasm compiler worker enabled. The checks verified the same game, advancing VBlanks, the new worker layout, and identical occupied save slots. The control used the earlier emulation worker with its build date aligned to the unchanged compiler bundle. The first instrumentation attempt mixed build dates, so the compiler client rejected the worker and that run was discarded. The test-only save import bypasses the player's slot label refresh, so the check compares occupied slots as reported by both workers.

| Browser and checkpoint | Demand regions before second VBlank | Longest interval between the first 12 VBlanks | Settings click through VBlank 12 |
| --- | ---: | ---: | ---: |
| WebKit, control | 1,506–1,532 | 167–170 ms | 1,028–1,053 ms |
| WebKit, code profile | 1,254–1,256 | 155–157 ms | 1,031–1,049 ms |
| Chromium, control | 1,519 | 164 ms | 1,260 ms |
| Chromium, code profile | 1,227 | 152 ms | 1,252 ms |

The temporary profile was 75–83 KiB. It offered 378–392 regions to the compiler alongside demand compilation. The change consistently reduced demand work and the longest post-restore interval in these tests. Total switch time overlapped. The performance effect has not been measured on a physical iPhone or installed Safari.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
