# Reuse virtual TCP connections for PSP HTTP

## Change

HTTP now honours persistent connections on the virtual TCP stack. `sceHttpEnableKeepAlive` and `sceHttpDisableKeepAlive` apply to a template or connection. An explicit template setting takes precedence over the link flag when creating a connection. The guest can override it on that connection. Each connection retains one idle socket for the same origin. A response releases its socket for reuse only after its complete framed body has been consumed and both peers permit persistence. Turning persistence off or deleting a connection closes its idle socket. [PSP SDK keep-alive imports](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [HTTP/1.1 connection management](https://www.rfc-editor.org/rfc/rfc9112.html#name-connection-management)

A closed idle socket is discarded before sending. If a reused socket fails before the response, GET and HEAD can retry once on a fresh socket. POST returns the failure directly. `sceHttpGetNetworkErrno` reports the latest socket error of that request, separately from the transient error value of another guest thread. [HTTP retry semantics](https://www.rfc-editor.org/rfc/rfc9110.html#name-idempotent-methods)

## Verification

- The guest regression first failed at the missing `sceHttpEnableKeepAlive` export. JIT and interpreter fixtures now exercise persistent HTTP/1.0 and HTTP/1.1, two requests on one socket, a second socket while a prior body is unread, server closure, a retried GET, a POST that returns `ECONNRESET`, and disabling persistence with an idle socket.
- The two-console localhost relay test downloads twice over the same TCP connection in each backend. It verifies a second request reaches the original guest socket without another DNS lookup and that a destination outside the virtual subnet still fails.
- Build, 1,109 unit tests, and 12 web server checks passed. `net/http/http`, `net/http/ids`, `net/inet/offline`, and `net/inet/tcp` passed on JIT, interpreter, and Wasm.
- All 810 integration tests passed on the published keep-alive code with Deno 2.9.9 and macOS WebGPU. The six shards passed 243/243, 114/114, 114/114, 113/113, 113/113, and 113/113.
- The pinned audit contains 414 reviewed pending pairs, with 384 unregistered, 10 local placeholders, and 20 registered partial implementations. Both keep-alive imports and `sceHttpGetNetworkErrno` now have guest-visible implementations. HTTPS and proxies remain pending. A physical PSP capture is unavailable for the template setting's precedence over the connection creation flag.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
