# Answer legacy HTTP Digest challenges over guest TCP

## Problem

The PSP SDK defines both Basic and Digest password callback types. The existing HTTP implementation invoked the callback only for Basic challenges. The pinned references list the authentication imports with incomplete behavior. [PSPSDK HTTP header](https://pspdev.github.io/pspsdk/psphttp_8h_source.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceHttp.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHttp.java)

## Change

Parse multiple authentication challenges and select supported Digest parameters before using Basic. An origin challenge passes the selected authentication type to the guest password callback or uses explicit URL credentials. An automatic proxy challenge uses the active WLAN profile and retries the challenged TCP peer. Calculate Digest over the exact request target and the entity bytes already provided to the send syscall. Forward proxy requests use the absolute URI, and CONNECT uses the tunnel authority. [RFC 2617](https://www.rfc-editor.org/rfc/rfc2617) · [RFC 7616 request targets](https://www.rfc-editor.org/rfc/rfc7616#section-3.4.6)

The implementation supports legacy MD5, MD5-sess, qop auth and auth-int, and MD5 challenges without qop. It uses an unpredictable client nonce when qop is present and tracks the count within the exchange. A redirect starts a fresh exchange. The audit keeps the imports partial pending physical PSP comparison, persistent credentials and nonce handling, and response authentication.

## Verification

- The preceding implementation used Basic in response to a combined Digest and Basic challenge. The regression now verifies callback type, exact MD5-sess proof, quoted parameters, and rejection of a duplicate nonce on JavaScript dynarec, interpreter, and Wasm.
- The infrastructure relay tests verify the independently calculated Digest for a binary POST with auth-int and a CONNECT authority with legacy MD5. They exercise explicit proxy headers, disabled proxy authentication, Basic fallback and credential scope across redirects. All six callback and relay cases passed in both Node and Deno across the three CPU backends.
- A synthetic MIPS ELF opened a guest socket, challenged its own client, verified the legacy Digest header against a fixed expected value, followed a redirect and exited through the game exit syscall. All three CPU backends passed through the normal headless loader.
- The production build, 1,221 unit tests and 12 serving tests passed. Four captured PSP cases passed on each backend, covering HTTP status, handle behavior, paired LAN traffic and access point scanning. The captures exercise the shared network paths. Digest itself was verified against the synthetic peers.
- The pinned audit remains at 418 pending pairs, comprising 335 unregistered imports, three local placeholders and 80 partial implementations.

## Investigation notes

- The paired LAN test name in runner output is shared by two fixtures. Selecting the output name directly looked for an absent standalone PRX. Selecting the client and host fixture names ran the paired test successfully.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
