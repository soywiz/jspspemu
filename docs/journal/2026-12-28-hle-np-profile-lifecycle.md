# Give the local NP profile an initialization lifecycle

## Problem

The two `sceNp` lifecycle exports returned zero without changing the state visible to a PSP title. The three profile record queries independently read the current console nickname.

## Change

Initialization captures the validated online ID used by `sceNpGetOnlineId`, `sceNpGetNpId` and `sceNpGetUserProfile`. Reinitialization refreshes it. Termination releases the local profile, and subsequent queries use the configured local nickname again. Queries before initialization retain this existing fallback. Both lifecycle exports reject interrupts, following Jpcsp's call-context check. [PPSSPP local ID initialization](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp.cpp) · [Jpcsp lifecycle exports](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNp.java)

The nickname supplies the local identity. An authenticated NP session and ticket provider remain unavailable, and termination stays partial in the audit.

## Verification

- The regression failed first on JavaScript JIT and interpreter because changing the configured profile changed the guest records immediately. Both now preserve the initialized ID, reject initialization and termination from an interrupt, and clear the ID for an invalid nickname on reinitialization. The tests also check the existing profile field offsets and output bounds.
- A MIPS ELF opened through the emulator's normal loader and resolved the PSP library imports. It checked the configured identity, three pinned record queries, termination, invalid identity handling and refresh on JavaScript JIT, interpreter and Wasm.
- The production build, 1,169 unit tests and 12 serving tests passed. The PSP captures for NP ticket parameter parsing, ad hoc APCTL initialization, ad hoc control initialization and system parameters passed on all three engines. The pinned audit reports 412 pending pairs, with 368 unregistered entries, eight local placeholders and 36 partial implementations.
- After incorporating the concurrent UMD compatibility change, the build, 1,171 unit tests and 12 serving tests passed. The MIPS ELF and five PSP captures covering NP ticket parameters, APCTL initialization, system parameters, UMD API and UMD waits passed again on each engine.
- A portable state restored the initialized ID in a fresh emulator. With a different configured nickname in that instance, the guest read the saved ID until termination, then read the current nickname.
- The six full JIT shards on the initial NP build passed 810 of 811 cases. `threads/scheduling/callcosts` again measured the lower-priority thread's CPU share at 50–90% across the second mono ATRAC decode, compared with more than 90% in the PSP capture. The actual and expected decodes both succeeded after roughly 700 µs. Alternating two isolated runs each on the published parent `4d6b50b6` and the NP build `06fca627` reproduced the same mismatch once in the parent and twice in the NP build. [Earlier timing results](2026-12-28-hle-umd-drive-event.md)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
