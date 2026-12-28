# Run PSP HTTP authentication and redirect callbacks

## Problem

Five HTTP imports for origin authentication and redirection were missing. The pinned references expose their NIDs and callback arguments, with inert handlers for these calls. [PSP firmware export table](https://pspdev.github.io/psplibdoc/modules/libhttp.prx_sceHttp.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceHttp.cpp#L644-L679) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHttp.java)

## Change

Enable and disable origin Basic authentication and run the guest credential callback on the thread waiting for the request. Pass the parsed realm and writable guest buffers through the Allegrex o32 calling convention, including stack arguments and the registering module's GP. The older two-argument import supplies a zero caller argument. An enabled request can also use its explicit URL credentials. The HTTP client retries a qualifying 401 once against the same TCP peer and suppresses origin credentials after a cross-origin redirect.

Run the guest redirect callback with the proposed method and response Location. A zero return uses the method written by the callback. A nonzero return exposes the redirect response to the caller. Request cancellation releases the HTTP wait and prevents a credential retry. Digest, persistent credential storage, the exact PSP defaults and callback semantics on physical hardware remain open. [Related callback declarations](https://docs.vitasdk.org/http_8h.html)

## Verification

- The new regression fails against the old module at the missing authentication enable import. It runs guest callback instructions on the JavaScript dynarec, interpreter and Wasm. It checks Basic challenge parsing, use of the callback's output and the older import, the retry limit, a method override, declined and cross-origin redirects, cancellation before retry, and callback registration after a save-state round trip.
- The synthetic MIPS ELF starts its own guest TCP server, checks the authenticated retry bytes, and verifies that the followed request uses HEAD. The normal headless loader passes on the three CPU backends. Chrome opens the same ELF through the local file picker and the emulator worker reaches its success-only exit path.
- The production build, 1,217 unit tests and 12 serving tests passed. The two HTTP relay regressions and the captured PSP cases `net/http/http`, `net/http/ids`, `net/inet/pair/lan` and `net/inet/apscan` passed. The four PSP cases were repeated for each CPU backend.
- The pinned audit reports 416 pending pairs, comprising 337 unregistered imports, three local placeholders and 76 partial implementations. The five new imports have working guest behavior and retain partial status for their unverified firmware contracts.

## Investigation notes

- A restore attempt while a guest HTTP callback was deliberately parked reached the emulator's existing busy boundary. The state regression now restores a completed HTTP session and authenticates a fresh request with the restored callback.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
