# Share the PSP timezone across RTC imports

## Problem

The system parameters advertised a fixed offset of −300 minutes while the local clock used the host timezone. A program converting a UTC tick itself could see a different calendar day. The import for UTC to local conversion (`0x34885E0D`) and the alarm accessors also failed the initial resolution tests.

## Change and investigation

- Initialize the PSP offset from the host at launch. This offset already includes any seasonal adjustment. Local clock, RFC 2822 and RFC 3339 formatting and both conversion directions now read the same PSP parameters. An explicit PSP daylight-saving flag adds an hour.
- Keep the original tick in 64-bit arithmetic. Converting through a JavaScript date loses sub-millisecond bits. Allow unaligned and overlapping tick buffers, checking both eight-byte ranges before writing, following [PPSSPP's conversion paths](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceRtc.cpp#L451-L497).
- Bind driver and firmware variants to the same module. Use the stable historical timestamps from [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceRtc.cpp#L69) in the absence of battery-backed history. Compare the [Jpcsp imports](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceRtc.java#L502) and [PPSSPP alarms](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceRtc.cpp#L943-L986). Neither supplies a full alarm implementation. Store the requested guest tick for readback and polling.

## Verification and limits

The focused tests cover a day boundary, fractional-hour offset, in-place round trip with seven low microseconds, invalid buffers, firmware aliases and alarm polling. Build, 619 unit tests, 11 server tests and five PSP tests passed (RTC arithmetic, conversion, lookup, clock and utility system parameters). The Chrome combat slot loaded successfully. A separate probe after loading it showed newer registrations disappearing from the HLE module manager, requiring a restore regression.

The initial offset stays fixed for the session. Treating null or zero as alarm cancellation is an emulation choice. There is no host wakeup or alarm callback delivery. Real hardware alarm timing remains unverified.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
