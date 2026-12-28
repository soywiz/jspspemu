# Answer Basic proxy challenges from the active WLAN profile

## Problem

NetParam could store a proxy username and password, but sceHttp could only send a Proxy-Authorization header supplied by the game. The PSP firmware catalog lists separate enable and disable proxy-authentication NIDs starting at 3.00. Pinned Jpcsp guesses no-argument signatures and returns zero without an effect. The pinned PPSSPP table has no implementation of these two exports. [Firmware catalog](https://pspdev.github.io/psplibdoc/modules/libhttp.prx_sceHttp.html) · [Pinned Jpcsp implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHttp.java)

## Change

Model the two calls as HTTP-session switches with authentication initially disabled. With opt-in and automatic proxy selection, a Basic 407 challenge retries the request once at the challenged TCP address. The retry verifies the same WLAN lease, profile and HTTP proxy setting before writing the header. The original guest bytes form the Basic credentials. The header exists only on the retry and a follow-up redirect starts with its own request. Manual proxies and explicit game-supplied headers keep their existing behavior. Proxy 407 cookies stay out of the origin cookie jar, and requests eligible for the automatic retry bypass the public response cache. [HTTP authentication](https://www.rfc-editor.org/rfc/rfc9110.html#section-11) · [Basic authentication](https://www.rfc-editor.org/rfc/rfc7617.html#section-2)

## Verification

- The guest test initially failed with a missing enable export in JavaScript JIT and interpreter. After implementation, both consoles passed against a local infrastructure relay. They check a combined Digest and Basic challenge, a quoted comma in a Digest-only challenge, an exact non-UTF-8 credential byte, proxy and origin separation, explicit headers, the same endpoint in manual mode, and a second 407 returned without a third request.
- The relay also verifies no DNS lookup between challenge and reply, a byte-identical POST body on the retry, a redirect with no carried credentials, and reuse of the earlier public cache entry after disabling authentication.
- The build passed 1,139 unit tests and 12 web server checks. The pinned inventory now records the two new exports as partial. It contains 408 review entries, with 372 unregistered reference pairs, 10 local placeholders and 26 partial local implementations.
- Physical PSP signature, initial state and return codes remain unverified. Digest, origin callbacks and HTTPS remain outside the verified behavior.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
