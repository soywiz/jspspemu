# Scope queued Ad Hoc datagrams to their radio link

## Problem

An accepted PDP send waits in the emulated WLAN queue before it reaches the relay. The delayed send checked only the group name. The old payload could reach peers after `sceNetAdhocTerm` and `sceNetAdhocInit`, because the PSP stays in the group and reuses the first socket ID. A backlog could also survive a disconnect and spill into a new group with the same name. [Physical PSP termination capture](../../data/pspautotests-disabled/tests/net/adhoc/term.expected) · [PPSSPP 29f0a23 termination](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L3745) · [Jpcsp 00ac4d6 termination](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhoc.java#L673)

## Change

Each queued transmission carries the allocation that owns the socket library and the current radio link generation. A delayed send reaches the relay only while both are current. Suspending or replacing the link invalidates old transmissions. The first transmission on a new link starts with an empty airtime queue. Pending timers use the save-state callback registry so a detached console can save while an invalidated timer is still in the queue.

## Verification

- The guest regression first used an eight-character group name with a trailing NUL in an eight-byte field. After using a valid terminated name, all three backends reproduced the stale packet after library restart. Only the fresh payload reaches the test transport after restart and again after reconnecting to a new link with the same name and earlier airtime pending. The 15 focused Ad Hoc socket tests pass.
- A separate portable-state probe saved immediately after disconnect, restored the detached state with pending radio timers, and ran the remaining guest reconnect assertions on all three engines. The regular browser player passed both PSP basic Ad Hoc transcripts over real WebRTC.
- The build, 1,557 unit tests and 14 local server tests passed. The PSP term, socket ID, basic, lifecycle and departed peer data captures passed on JavaScript dynarec, interpreter and Wasm. The pinned inventory still records 542 pending pairs, with zero unregistered. The historical recovery bundle passed `git bundle verify`.
- The European Bomberman Game Sharing offer and request carried the configured console names. The receiving Chrome instance launched the transferred executable over real WebRTC.
- The first isolated paired timing capture passed on the original JavaScript dynarec build. A repeat on the new build while the browser test was running differed in two timing samples. The 16-byte polled PDP median was 6,576 µs versus 4,301 µs on hardware, and the shortest Matching SendData reply was 2,030 µs versus 5,764 µs. With Chrome closed, the sole mismatch was the 16-byte blocking PDP median at 6,302 µs versus 4,174 µs. All 30 packets returned. An isolated repeat with the original implementation reproduced the polled median at 6,575 µs. The patch preserves the airtime formulas and comparison thresholds.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
