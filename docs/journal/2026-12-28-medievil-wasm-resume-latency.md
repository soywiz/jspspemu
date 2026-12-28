# Measure reentry and compiler batch latency in MediEvil

## Investigation

Direct JAL targets are queued for the compiler worker. A call also reveals the caller's continuation at PC + 8. JR RA takes its actual destination from the return register before executing the delay slot. Earlier trials measured [separate continuations](2026-12-28-medievil-wasm-boundary-prefetch.md), [fixed exits](2026-12-28-medievil-wasm-block-exits.md), and [thread wait and time-slice resumes](2026-12-28-medievil-wasm-thread-resume.md).

This trial checked whether interpreted execution can return to Wasm sooner when a compiled entry already exists inside the current region. One variant checked at nonsequential transfers. Another checked after every interpreted instruction. Both used the existing eligibility check, which prevents entering Wasm inside a pending branch delay slot. Separate variants submitted partial compiler batches at the scheduler's host yield or lowered the submission thresholds from 24 regions and 4 ms to eight regions with an immediate timer.

## Verification

Replayed Dan's Crypt and the Graveyard from slots 4 and 5 in fresh Chrome workers with WebGPU at 4× and xBRZ textures. Restored at boot vblank 150 and measured from the first resumed vblank to vblank 120 with fixed movement and camera input. Each run presented 118 frames with no generated JavaScript regions, Wasm failures or open error dialogs.

| Scene and variant | Cold window | Longest vblank interval | Compiler requests |
| --- | ---: | ---: | ---: |
| Crypt, control, two runs | 2.174–2.203 s | 119–120 ms | 226–228 |
| Crypt, check after nonsequential transfers | 2.192 s | 122 ms | 231 |
| Crypt, check after each instruction | 2.174 s | 125 ms | 222 |
| Crypt, submit at host yield | 2.196 s | 122 ms | 326 |
| Crypt, submit at host yield and check transfers | 2.189 s | 120 ms | 319 |
| Crypt, smaller batches | 2.191 s | 118 ms | 513 |
| Graveyard, control, two runs | 2.243–2.253 s | 222–234 ms | 184–185 |
| Graveyard, check after nonsequential transfers | 2.254 s | 232 ms | 182 |
| Graveyard, check after each instruction | 2.249 s | 226 ms | 185 |
| Graveyard, submit at host yield | 2.256 s | 231 ms | 242 |
| Graveyard, submit at host yield and check transfers | 2.251 s | 231 ms | 239 |
| Graveyard, smaller batches | 2.291 s | 253 ms | 426 |

The extra entry checks stayed close to the control times. Earlier submission increased the number of messages, and the smallest batches produced the longest Graveyard stall. The production dispatcher and batch sizes are unchanged. The largest cold gap ended at the second resumed vblank throughout the comparison. The harness deliberately paused the final run after vblank 120. Releasing it advanced 181 vblanks and 182 presentations in three seconds with no dialog.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
