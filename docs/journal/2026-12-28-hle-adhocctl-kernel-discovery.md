# Ad hoc control driver callbacks and discovery

## Change

- Implemented the handler registration and removal exports in `sceNetAdhocctl_lib` (0xF8BABD85 and 0x1C679240). Public and driver handlers use the same IDs and limits. The discovery-start notification is delivered to driver handlers.
- Implemented discovery sleep and wake-on-LAN sleep (0xF6057CC4 and 0x1A2B6D03) on the existing ad hoc discovery transport. A matching remote discovery beacon wakes the controller with the corresponding PSP event. Disconnect and termination cancel the watch and pending wake.

## Verification

- Both guest engines originally failed at the missing driver import. They now execute real guest callbacks and verify the discovery, wake and wake-interrupt events, library boundaries, handler IDs, and that a stale watch cannot wake the next session.
- Build, 866 Node tests, and 12 local server tests passed. The paired PSP discover and game-mode cases plus control initialization passed on the JIT. Discover and control initialization also passed on the interpreter. The new driver imports were exercised through a synthetic discovery transport because the pinned guest fixtures use the public library.
- After integrating the concurrent GE tessellation change, the build, 867 Node tests, 12 server tests, and the PSP Bézier, spline and ad hoc initialization fixtures passed.
- The pinned audit reports 620 unresolved candidates. The driver suspend export (0x1572422C) remains unresolved because PPSSPP returns success without suspending the controller.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
