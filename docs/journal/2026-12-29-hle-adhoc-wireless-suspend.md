# Suspend and wake the PSP through ad hoc discovery

## Problem

The firmware import `sceNetAdhocctlRequestSuspend` at `0x1572422C` was unresolved. The pinned PPSSPP kernel handler does not suspend. It records that the public Discover request becomes eligible after the WOL interrupt event. The captured single-console test rejects the request when there is no peer. [Firmware export catalog](https://pspdev.github.io/psplibdoc/modules/pspnet_adhocctl.prx_sceNetAdhocctl_lib.html) · [Pinned discovery reference](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp) · [PSP discovery capture](https://www.ppsspp.org/docs/development/adhoc/api/scenetadhocdiscover/)

## Change

The internal import queues the existing PSP power suspend sequence. The transport delivers a matching discovery beacon to a live WOL watch while the guest clock is stopped. The power module resumes the guest, and the control library then delivers the WOL interrupt event and returns to disconnected. A beacon that arrives during preparation is held until the power worker finishes suspending. Public mode-one discovery registers a watch and allows one suspend request after its WOL event and termination.

The firmware's exact validation and physical radio wake conditions remain unverified. In particular, the relay probe exercises wake while a WOL watch is live. The public request after termination is verified with the normal virtual power-switch resume path. Both imports remain partial. The reference audit has 465 pending pairs in 101 libraries, with 301 explicitly unimplemented, 164 partial and zero unregistered candidates.

## Verification

- The new guest tests initially failed at the unresolved kernel import and at the absent public WOL watch. They now pass on all three engines with a matching beacon during sleep, a beacon during preparation, cancellation of a stale watch, and one public request after termination.
- Two synthetic MIPS ELFs use the regular headless loader and the local WebSocket relay. The receiving guest verifies that it slept, resumed once and returned to disconnected after the second guest starts discovery. The initial probe shared one RAM instance across the consoles. Allocating independent guest RAM allowed both ELFs to complete on dynarec, interpreter, and Wasm.
- The APCTL unit fixture reached its assertion before both callbacks ran when the scheduler yielded to the host. It now clears the callback output and waits for both notifications while retaining the exact count and event assertions.
- The captured `net/adhoc/discover`, `net/adhoc/adhocctl` and `power/cpu` cases passed on all three engines. The paired `net/adhoc/pair/discover` also passed on each engine. The interpreter initially timed out joining the pair. Both the comparison run on `091cbad8` and the repeat of the changed build passed.
- `npm run build` passed. A unit run alongside the captures failed once in the camera microphone timing test. The final unit run with the captures stopped passed all 1,414 emulator tests and all 12 serving tests.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
