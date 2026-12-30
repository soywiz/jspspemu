# Report radio loss to an in-progress ad hoc discovery

## Problem

Turning off the WLAN switch during a discovery cleared the ad hoc control state and closed the transport watch. `sceNetAdhocDiscoverGetStatus` still reported an in-progress search after the switch came back on. The abandoned watch could never deliver the wake required to start the search timeout or finish the operation.

PPSSPP `29f0a23` records ad hoc control error events and writes the reason to the caller's result when discovery updates. Its control layer uses `0x80410B03` when the WLAN switch drops during a request. Jpcsp `00ac4d6` reports a peer after a fixed delay without checking the radio. [PPSSPP control error](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L764), [PPSSPP discovery error handling](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L5724), [Jpcsp discovery](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocDiscover.java#L57)

## Change

Ad hoc control records radio loss in an already active discovery and releases its transport as before. The guest observes the result on its next discovery update, even after the switch has been turned back on. The error is written into the original request and the guest can terminate it and begin another search. Radio loss also clears a permission to suspend from an earlier WOL search. Both parent network shutdown and radio loss look up the initialized discovery module without creating an instance.

## Verification

- The new guest regression switches WLAN off and back on via the Syscon import between two discovery updates. The previous build remained in progress on the JavaScript JIT, interpreter and Wasm. The fix closes one watch, preserves the result until the guest calls Update, delivers `0x80410B03` and starts a fresh search after Term. The focused suite passed 24 of 24.
- A standalone MIPS ELF opened in the ordinary Node headless entry point exercised the same switch sequence before the control transition completed. All three CPU engines reported the radio loss, accepted a second search and retained its result sentinel through parent shutdown.
- The PSP discovery capture with one console, the paired discovery capture, `net/adhoc/adhocctl` and `power/cpu` passed on all three engines. Those captures verify the neighboring lifecycle and clock behavior.
- After fast-forwarding the isolated worktree to `811fcf59`, the paired capture, ad hoc control and power captures passed again in Wasm. The unit suite passed 1,532 of 1,532 tests and the local server suite passed 14 of 14.
- The production build passed. The pinned inventory now records `sceNetAdhocDiscover/0x52DE1B97` as partial, bringing the pending count to 540. Transport-based selection of host and scanner still differs from the original timed alternation described by PPSSPP.

The precise hardware timing and error for a physical PSP losing WLAN in this state remain unverified.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
