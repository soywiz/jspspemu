# Authenticate direct PSP HTTPS over guest TCP

## Problem

The HTTP module rejected every HTTPS request. The pinned references track the HTTPS initialization flag or return placeholder results for certificate loading. The PSP SDK documents the zero-argument initialization and default certificate calls. [PSP SDK](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceHttp.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHttps.java)

## Change

Add the four lifecycle and trust imports and use the pinned Mbed TLS engine for direct HTTPS over the existing guest TCP sockets. A session must establish a verified chain and a matching server identity before HTTP sends headers or a body. The documented calls with zero arguments use bundled Mozilla roots. The path variant can use one guest VFS file with PEM CA certificates or one DER certificate. The browser build copies and version-caches the TLS assets and includes the license and notices. [Mbed TLS package](https://github.com/ai-ecoverse/homescoop/tree/main/packages/tls-engine)

HTTPS end and state restore close live encrypted connections. A restored guest can initiate a new connection using the saved trust configuration. Client identity, PSP certificate list and selector formats, HTTPS proxy tunnels and physical PSP interoperability remain open. The browser and headless implementation use TLS 1.2 or 1.3.

## Verification

- Guest import stubs exercised the JavaScript dynarec, interpreter and Wasm on Node and on Deno. Node's independent TLS server exchanged an HTTP request and response via a guest TCP socket. The cases verified custom trust, default trust replacement, a matching IP SAN, rejection of a peer with a different address or an untrusted CA, rejection of a malformed trust file and unauthenticated TCP EOF, and closing an active response through the HTTPS end import. The certificates and key under the test fixtures are synthetic and used only for the loopback server.
- A synthetic MIPS ELF resolved the lifecycle imports through the headless loader, checked return values and exited successfully on all three backends. Chrome opened the same ELF through the local file picker, loaded the ESM, Wasm and root bundle from the CPU worker, and reached the guest's success-only exit path.
- The production build, 1,212 unit tests and 12 serving tests passed. The focused HTTPS cases also passed on Node 20 and with Web Crypto supplied by the Node built-in module when absent globally. The HTTP relay regressions passed on the dynarec and interpreter. The captured PSP cases `net/http/http`, `net/http/ids`, `net/inet/pair/lan` and `net/inet/apscan` passed on all three backends.
- The pinned audit reports 416 pending pairs, comprising 342 unregistered imports, three local placeholders and 71 partial implementations.

## Investigation notes

- LibreSSL initially encoded the synthetic EC keys with explicit curve parameters. The trust-store import rejected the test CA and accepted the bundled roots. Regenerating the fixture with named P-256 parameters let the independent server test exercise the complete verified connection.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
