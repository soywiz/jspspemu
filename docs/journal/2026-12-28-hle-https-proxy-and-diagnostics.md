# Tunnel PSP HTTPS through the configured proxy

## Problem

The HTTP module rejected HTTPS whenever a proxy was configured. It also exposed only the generic HTTP SSL failure to the guest. The firmware catalog places the HTTPS and network diagnostic imports in `sceHttp`. The pinned emulators supply names or placeholder handlers. [PSP firmware export table](https://pspdev.github.io/psplibdoc/modules/libhttp.prx_sceHttp.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceHttp.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHttps.java)

## Change

Use the configured proxy to open an HTTP CONNECT tunnel over guest TCP. The CONNECT authority uses the HTTPS host and port, with 443 as the default. A successful response switches the socket to TLS immediately after the headers. The existing profile Basic retry responds to one proxy challenge on the same TCP peer. Proxy credentials go on CONNECT, and origin headers go inside the authenticated tunnel. [HTTP CONNECT](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.3.6)

Record resolver and transport errors for `sceHttpGetNetworkPspError`. Record CONNECT, handshake and certificate errors for `sceHttpsGetSslError`, with detail bits derived from Mbed TLS verification. The send and read imports retain their existing HTTP SSL error for these failures. The typed SSL query uses a request handle, following the Vita declaration. The first-argument ABI, network subcode mapping and error details on a physical PSP remain unverified. [Vita HTTPS declarations](https://docs.vitasdk.org/http_8h.html) · [Mbed TLS verification flags](https://arm-software.github.io/CMSIS-mbedTLS/latest/group__x509__module.html)

## Verification

- The new regression fails against the old module at the missing SSL error import. On Node and Deno, the dynarec, interpreter and Wasm exchanged HTTPS on direct sockets and through CONNECT with an independent Node TLS peer. The cases verify proxy and origin header scope, rejection by the proxy, name mismatch, an untrusted CA, expired and future certificates, and an unauthenticated TCP EOF. Certificate checks use the synthetic CA and test leaf certificates.
- The infrastructure relay tests passed on the dynarec and interpreter. Two guest consoles verify one automatic CONNECT retry after 407, the credentials of the connected WLAN profile, and the absence of a second hostname lookup. The proxy's second 407 is reported as an HTTPS proxy error.
- A synthetic PSP ELF checks exact CONNECT requests, detects the client's first TLS record, and reads the proxy and transport failure codes through both diagnostic imports. The normal headless loader passes on the three CPU backends. Chrome opens the ELF through the local file picker, loads the TLS assets in the CPU worker, and reaches the guest's success-only exit path.
- The production build, 1,217 unit tests and 12 serving tests passed. The captured PSP cases `net/http/http`, `net/http/ids`, `net/inet/pair/lan` and `net/inet/apscan` passed on all three CPU backends.
- The pinned audit reports 418 pending pairs, comprising 337 unregistered imports, three local placeholders and 78 partial implementations. The two diagnostic imports enter the pending ledger as partial implementations because both pinned references list them without working behavior.

## Investigation notes

- The first relay probe passed a connection handle where the connection constructor requires a template. The rejected create call left the proxy waiting for an incoming socket. Using the template and explicitly enabling the active profile on the new connection made the test exercise the CONNECT exchange.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
