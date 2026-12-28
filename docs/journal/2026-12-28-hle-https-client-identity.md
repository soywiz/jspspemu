# Load PSP HTTPS client identities from guest files

## Problem

The path-based HTTPS initializer could load trusted roots, while its two client identity arguments always caused an invalid parameter error. Jpcsp identifies them as the certificate and key file paths. Its implementation records the initialized state without loading the files. [PSP firmware export table](https://pspdev.github.io/psplibdoc/modules/libhttp.prx_sceHttp.html) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHttps.java#L181-L207) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceHttp.cpp)

## Change

Accept an optional client certificate chain and matching private key from the guest filesystem. Resolve both paths when the guest calls the initializer. The existing TLS engine validates the pair during initialization and presents the identity during authenticated direct or tunneled connections. PEM chains and PEM or DER keys work with the same server certificate and hostname checks. A redirect to a different origin drops the identity for the redirected request. [TLS engine client credentials](https://github.com/ai-ecoverse/homescoop/tree/main/packages/tls-engine) · [TLS certificate authentication](https://www.rfc-editor.org/rfc/rfc8446.html#section-4.4.2)

Keep the host's private key copy outside the save-state graph and clear it at HTTPS shutdown, game teardown and restore. The saved public chain and guest path allow the emulator to reload the matching key after restoring. A missing key file or mismatched key produces a certificate failure. The firmware's CA path-list format, in-memory certificate structures, encrypted key files and hardware interoperability remain unverified.

## Verification

- The previous implementation fails the regression at the mismatched-key check. The new implementation rejects incomplete pairs and mismatched keys and performs mutual TLS on the JavaScript dynarec, interpreter and Wasm on Node and Deno. An independent TLS server authenticates the exact client leaf in TLS 1.2, TLS 1.3 and through a CONNECT proxy. A server that requires a client identity rejects the cross-origin redirect. The guest regression checks continued use after changing the source key file during the live session, rejection after restoring with the wrong source key, and a successful retry after the matching file becomes available.
- The synthetic MIPS ELF writes its synthetic credentials through the normal guest file imports, checks a mismatched key, initializes valid identities with and without a CA path, and exits. It passed via the headless loader on the three CPU backends and via the local file picker in Chrome.
- The production build, 1,217 unit tests and 12 serving tests passed. The captured PSP cases `net/http/http`, `net/http/ids`, `net/inet/pair/lan` and `net/inet/apscan` passed on the three CPU backends. These captures cover the shared network paths.
- The pinned audit remains at 418 pending pairs, comprising 337 unregistered imports, three local placeholders and 78 partial implementations.

## Investigation notes

- A stand-alone Node TLSSocket exchanged records and omitted the server authorization state used by the assertion. A standard TLS server over the same duplex bridge verifies the peer and exposes its public certificate. The bridge forwards the host's close after a rejected handshake so the guest completes under both Node and Deno.
- The first ELF placed a file path over the exit library name in its fixture data. The guest printed its success marker and could not exit through the expected import. Moving the fixture paths after the import table restored the normal exit.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
