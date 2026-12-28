# Share the Go!Messenger account name with the PSP registry

## Changes

- Implemented `sceUtility` NIDs `28D35634` and `ECE1D3E5`. They read and write the Go!Messenger account name through `/CONFIG/NETWORK/GO_MESSENGER/auth_name` in the same system registry tree used by `sceReg`. Jpcsp supplies the getter and setter semantics. PSPLibDoc records both exports from firmware 3.50. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/utility.prx_sceUtility.html)
- Reviewed 28 dialog placeholders and two partial sign-in exports. The pinned references omit the savedata error, PSN, PS3 scan, netplay, RSS reader, RSS subscriber, and Store Checkout dialog behavior. Their sign-in paths can report authentication without an online service. The inventory leaves these NIDs unresolved with evidence.
- The audit records 488 unregistered candidates, with 257 awaiting review. The utility getter and setter implement local configuration. The Go!Messenger service and account verification remain unavailable.

## Verification

- The new MIPS tests failed on the missing NIDs. An intermediate implementation accepted a guest output span that crossed the scratchpad boundary. The final implementation validates the full 64-byte output against the memory map before writing. Both backends now pass bounds checks and bidirectional registry updates.
- The build, 917 unit tests, and 12 local server tests passed. `misc/reg`, `utility/savedata/initstatus`, and `net/inet/apscan` passed on the JIT and interpreter. Those captures exercise neighboring registry and utility behavior. No Go!Messenger import capture is available in the pinned catalog.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
