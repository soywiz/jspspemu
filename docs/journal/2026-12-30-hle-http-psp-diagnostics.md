# Report PSP transport errors through the HTTP request

## Problem and change

Mega Man Powered Up (`ULUS10091`) queries `sceHttpGetNetworkPspError` on a failed request and checks for `0x80010004` to distinguish an interrupted socket. The emulator returned the generic HTTP failure a second time. HTTP now converts the recorded socket errno with the same encoding as `sceNetInetGetPspError`. The top-level HTTP result and existing resolver and TLS diagnostics are preserved. [PPSSPP socket error implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceNetInet.cpp)

## Verification

- The guest TCP regression failed on the generic subcode before the fix. On all three backends, the same test now checks interruption, timeout and connection reset, followed by a successful exchange. The test reads the raw errno as well as the PSP diagnostic from the request and its parent connection.
- The original Mega Man send import processed actual guest TCP requests. After interruption or reset, the harness passed the worker result to the original error branch at `0x089c0918`. It read `0x80010004` and selected state 3 for interruption, and read `0x80010068` and selected state 2 for reset. This passed on JavaScript dynarec, interpreter and Wasm.
- Mega Man and Everybody's Golf 2 both pass the same HTTP request ID to SendRequest and the SSL diagnostic. Mega Man and LittleBigPlanet pass two zero arguments when loading default HTTPS certificates. The independent HTTPS suite passed on all three engines. Exact TLS flags and the complete diagnostic mapping on physical PSP hardware remain unverified.
- The production build, 1,579 unit tests, and 14 local server tests passed. Captures for HTTP, paired TCP, NP ticket parameters and Ad Hoc initialization passed on all three engines. The pinned HLE inventory contains 550 pending pairs with all of them registered.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
