# Network driver and WLAN utility settings

## Change

- Restored the interface drop-rate and drop-duration getters and setters through `sceNetIfhandle` and its matching driver library. These calls retain and report guest settings as in the pinned references. Packet delivery continues to use the current transport since the reference WLAN drop decision is a placeholder.
- Restored the utility integer setter for the ad hoc channel and WLAN power saving. The live configuration reflects valid changes and rejects unsupported channels and settings. The references disagree on the utility string setter, which remains unresolved.

## Verification

- Four guest-stub regressions failed on missing imports and passed on both the JavaScript JIT and interpreter. Cases cover driver alias state, optional and unaligned outputs, channel validation and round-tripping utility settings.
- Build, 792 Node tests and all three paired PSP system-parameter and network fixtures passed. The pinned audit reports 747 unresolved reference candidates.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
