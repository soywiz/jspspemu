# Finish ad hoc discovery after a control failure

## Problem and change

Closing `sceNetAdhocctl` cancelled the underlying watch but left the public `sceNetAdhocDiscover` request in progress. Reinitializing the control library could not recover the old request. Discovery also discarded errors from its calls to create or scan for an ad hoc group, allowing an invalid group to be reported as a timed-out search.

A closed control session now cancels its watch immediately and leaves the terminal result for the next guest Update. Update writes `0x80410B08` for an interrupted search unless the operation already had another terminal result. A new session can connect before the old search reports its result. Create and Scan errors now reach the guest result word. PPSSPP `29f0a23` stops the control worker on Term and copies errors from control calls into the discovery result. Jpcsp `00ac4d6` completes discovery after a fixed delay with a peer-found result. The control-close error is the emulator's locally modeled behavior. [PPSSPP control shutdown](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L3269) · [PPSSPP discovery error path](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L5738) · [Jpcsp discovery](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocDiscover.java#L57)

## Verification

- The normal PSP loader located discovery and control termination imports in three local executables, including the European releases of Gods Eater Burst and Dissidia 012. The error paths were reproduced with guest fixtures. Their occurrence during retail gameplay remains unverified.
- The two new guest regressions first failed on all three engines with status 1 instead of 2. The focused run passed 36 of 36. It checked the result sentinel before Update, a late wake from the old watch, normal connection after reopening control, and the original error for an invalid group. A standalone PSP ELF passed the shutdown and reopen sequence through the normal Node entry point on JavaScript dynarec, interpreter, and Wasm.
- The captured PSP cases `net/adhoc/ctlinit`, `net/adhoc/discover`, `net/adhoc/pair/discover`, and `net/adhoc/term` passed on all three engines. The paired case used two emulator instances connected through the local relay.
- The production build, all 1,568 unit tests, and all 14 local server tests passed on top of `cc27a572`. The pinned inventory regenerated with 542 pending pairs and zero missing registrations. The Update HLE retains its partial status because the physical PSP shutdown result and radio role selection remain unverified.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
