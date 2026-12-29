# Enforce the PSP HTTP response header size limit

## Problem

`sceHttpSetResHeaderMaxSize` was missing from JSPspEmu. PSPSDK declares the object ID and maximum byte count for this call. Jpcsp marks the export unimplemented and PPSSPP omits it from the pinned HLE table. JSPspEmu always used the parser's 64 KiB limit. [PSPSDK](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [Firmware exports](https://pspdev.github.io/psplibdoc/modules/libhttp.prx_sceHttp.html) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceHttp.java#L1097-L1102) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceHttp.cpp)

## Change

Register `sceHttp/0xC98CBBA7` and store the configured limit on the HTTP object. Connections inherit the template limit and requests inherit the connection limit when created. A request can set its own limit before sending. The HTTP parser checks the complete header, including the terminating CRLF pair, before exposing a response to the guest. The cache uses the same limit on the headers it would return. A guest receives `ERROR_HTTP_TOO_LARGE_RESPONSE_HEADER` when the selected limit is exceeded.

The setter accepts positive sizes up to the emulator's existing 64 KiB header bound. The limit covers origin HTTP and HTTPS and plain HTTP proxy responses. TLS CONNECT negotiation uses the transport parser's existing bound. PSP limits, exact per-object rules and error ordering remain unverified on hardware.

## Verification

- The relay regression failed on the missing export on all three CPU backends. It now tests an inherited limit, an override on the connection, a split header one byte over the limit, an exact-size header followed by body bytes, and a request-level cache rejection followed by a successful retry.
- A guest ELF running its own TCP peer passed through the normal Node headless loader with JavaScript dynarec, interpreter and Wasm. It makes both boundary requests and checks the accepted status and reported size. The first ELF put the request's 64-bit length on the stack and got `ERROR_HTTP_INVALID_PARAMETER`. Passing its low and high words in Allegrex argument registers fixed the probe. [Allegrex calling convention](https://www.psdevwiki.com/psp/CPU)
- The build, 1,322 unit cases, and 12 serving checks passed. Six recorded PSP HTTP and socket fixtures passed on each backend. The exact size tests use the synthetic peer because those recordings contain no invocation of this setter.
- The pinned audit reports 432 pending pairs, including 327 unregistered pairs, three local placeholders and 102 partial implementations. The setter enters the pending audit as a partial implementation because the earlier reference entry was explicitly unimplemented.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
