# Measure GE RAM reads and depth clear coverage in Rotterdam

## Investigation

Replayed 180 guest vblanks from Resistance: Retribution slot 4 in Chrome at 4× with WebGPU, xBRZ textures, the dedicated Wasm backend and the same trigger input. Guest RAM was in fast mode. The GE made approximately 987,000 RAM bus reads in the cold probe and 1,089,000 in the warm probe. Each read returned its original view and the sampled cache tags held zero shadow lines. In the warm run, about 870,000 reads requested between 64 and 511 bytes. Per-call timers add overhead at this call volume, so a separate experiment timed the real replay.

| Chrome run | Existing bus read | Diagnostic bypass |
| --- | ---: | ---: |
| Cold | 4.873–4.895 s | 4.902–4.911 s |
| Warm | 4.152–4.258 s | 4.068–4.187 s |

Every trial presented 177 frames and generated zero JavaScript regions. The warm ranges overlapped and the cold samples were slightly slower with the diagnostic bypass. The bypass applied to isolated workers in fast RAM mode. The release bus path still checks for cached aliases.

A separate warm trace counted 196 depth snapshots with a known clear of zero from column 0 through 479 across all 272 rows, alongside 196 without a known clear. The snapshots use a 512-halfword stride and 1,024-byte eDRAM translation. Under that permutation the 32 columns outside the clear occupy two physical runs per row. Eagerly publishing the known rectangle would still leave unresolved bytes in each 4 KiB page. The CPU currently checks ownership at page granularity before reading, so materializing the visible rectangle alone would leave the mailbox calls in place. The earlier optimization continues to serve exact clear values on demand. [Depth clear retention](2026-12-28-resistance-retain-depth-clear.md)

In another cold and warm replay, 912 of 980 synchronous halfword requests fell inside a recorded clear in each run. Those 912 reads occupied 342 groups when split at each guest vblank and intervening command from the CPU to the GE. Even with perfect reuse within that boundary, a scheme that first asks the GE for the clear could avoid at most 570 of the 980 requests. The depth command returned zero for every request, so the existing idle-list reply never granted a contiguous run of reads from the CPU side during this sequence.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
