# Send and receive PSP HTTP session cookies

## Change

`sceHttpEnableCookie` and `sceHttpDisableCookie` control the virtual HTTP client's cookie jar. A new connection inherits its template setting and can override it. Enabled exchanges process each `Set-Cookie` field and select a fresh `Cookie` header for the destination of every request or redirect. The guest jar uses `tough-cookie` for domain and path matching, public-suffix rejection, sorting, and Secure cookie rules. Expiration uses the PSP clock. An explicit guest `Cookie` header keeps its existing behavior, including stripping it when following a cross-origin redirect. The emulator serializes the jar in guest save states and clears the HTTP session at shutdown. [PSP SDK HTTP API](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [RFC 6265](https://www.rfc-editor.org/rfc/rfc6265.html) · [tough-cookie](https://github.com/salesforce/tough-cookie/tree/v6.1.1)

## Verification

- The relay fixture first failed on both engines at missing import `0x0DAFA58F`. With the two exports registered, it checked persistent TCP, a path-specific cookie, host isolation on a manual proxy request, exclusion of a Secure cookie and an unrelated Domain attribute, expiry after advancing the PSP clock, and disabled receipt and transmission. Both JIT and interpreter passed through the real localhost WebSocket relay.
- The loopback guest fixture checks that a serialized cookie jar survives `sceHttp` teardown and restore, and that a redirect response updates the next request. The first teardown was made through a fixture syscall that was linked after the checkpoint. Restoring reinstated the prior syscall table while the fixture retained the newer slot number. Calling teardown through the module for the fixture setup resolved that mismatch. The network operations and their assertions still use guest imports on JIT and interpreter.
- Build, 1,112 unit tests, and 12 web server checks passed. The four PSP HTTP and Inet captures passed on JIT, interpreter, and Wasm. Chrome loaded the standard WebGPU cube demo on the main thread, with a renderer worker, and with split workers. Each mode animated, suspended, and resumed.
- The six full JIT shards passed 809/810. `threads/scheduling/callcosts` reproduced the known mono ATRAC scheduling difference. The lower-priority thread received 50–90% of a decode interval versus more than 90% in the PSP capture. Alternating the isolated fixture across builds produced two passes in three runs before cookies and zero in three at `7db0d0f9`. The cookie library now initializes on demand in the follow-up system-cookie batch.
- PPSSPP `29f0a23` and Jpcsp `00ac4d6` leave both cookie toggles without effect. The SDK names the template and connection handle types. Physical PSP results for the default mode and reset behavior are unavailable. Explicit system-cookie file load and save remain pending.
- The pinned audit reports 411 pending pairs, with 380 unregistered, 10 local placeholders, and 21 partial local implementations.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
