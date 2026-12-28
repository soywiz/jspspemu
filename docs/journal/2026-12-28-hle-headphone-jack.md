# Report the virtual PSP headphone jack through Syscon and HPRM

## Problem

The Syscon headset callback import was absent and HPRM always reported disconnected headphones. Pinned Jpcsp exposes the Syscon callback and returns a fixed disconnected value for its query. It already represents headphones separately from the remote and microphone in HPRM. uOFW reads the headphone bit on Syscon input replies and invokes the registered callback on a change with the new level, callback argument and saved GP. [Jpcsp Syscon](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceSyscon.java#L1044) · [Jpcsp HPRM](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHprm.java) · [uOFW Syscon](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c)

## Change

`Emulator.setHeadphoneConnection` changes the virtual jack and schedules the same Syscon GPIO interrupt path used by other switch callbacks. The original and 6.60 Syscon imports read and observe one state. Both HPRM libraries read that state, including through `sceHprmGetHpDetect`. LoadExec retains the jack connection when it replaces the guest. The initial setting is disconnected. This models detection and notification. Host audio routing and wired-remote or headset-microphone behavior remain separate.

The obfuscated PSP catalog associates 0x3032943A with the headphone getter by matching heuristics. The uOFW 6.60 export table identifies it as the Bluetooth power query and identifies 0x2D6F2728 as the headphone query. The uOFW installer map pairs the original getter and callback with the corresponding 6.60 exports. [6.60 firmware exports](https://github.com/uofw/uofw/blob/master/src/syscon/exports.exp) · [Original-to-6.60 mapping](https://github.com/uofw/uofwinst/blob/master/SystemControl/nid_660_data.c)

## Verification

- The new fixture failed in JavaScript JIT and interpreter because the original Syscon getter had no export. Both modes now verify the initial and live jack state, both Syscon revisions, HPRM detection, GPIO arguments and GP, duplicate levels and callback removal. The LoadExec fixture reads the connected jack again from the replacement guest.
- The published build at `d8df4eaa` passed 1,145 unit tests and 12 web server checks. The captured `ctrl/ctrl`, `ctrl/sampling/sampling`, `power/power`, `umd/callbacks/umd` and `modules/loadexec/loader` tests passed in JavaScript JIT, interpreter and Wasm.
- The six full JIT shards at `7bf22713`, before the concurrent Wasm rebase, passed 810/811 with Deno 2.9.9 and macOS WebGPU. The results were 244/244, 113/114, 114/114, 113/113, 113/113 and 113/113. `threads/scheduling/callcosts` hit the known ATRAC scheduling variance and passed in the first isolated repeat on the same bundle. Alternating the published `d8df4eaa` with the earlier `c3ad8901` produced one pass in three runs on each revision. Both showed the same 50–90% bucket for the slow thread during the second mono decode against the PSP capture's expectation of over 90%. [Earlier timing investigation](2026-12-28-hle-http-proxy-auth.md)
- The pinned raw review remains at 408 entries. Its `sceSyscon/0x672B79E8` row identifies the callback in `sceSyscon_driver`. It had previously classified the device as unavailable.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
