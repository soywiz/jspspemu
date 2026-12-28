# Carry PSP HTTP requests over the virtual TCP stack

## Change

`sceHttpSendRequest` now connects through the existing guest Inet sockets. Numeric guest loopback addresses use the local TCP stack. Infrastructure connections use the existing virtual access point and DNS relay, with TCP destinations confined to that network. The request thread waits for the response headers. `sceHttpReadData` can then wait for the next part of a fixed-length, chunked, or close-delimited body. Status, content length, and the original response headers are available through the PSP imports. Deleting a request frees its guest header block and closes its socket. [PSP SDK HTTP API](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceHttp.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceHttp.java) · [HTTP/1.1 framing](https://www.rfc-editor.org/rfc/rfc9112.html)

The new redirect imports enable or disable following a `Location` on the template or connection. The abort import closes the active socket and returns `ERROR_HTTP_ABORTED` to the waiting caller. Connect, send, and receive timeouts use the guest clock. The initial HTTP implementation opens one TCP connection per exchange. TLS, proxies, and reuse of persistent connections remain pending. The PSP hardware capture for `net/http/http` covers the offline DNS error path. Online cases use guest programs connected to controlled servers.

## Verification

- The guest regression first failed because `sceHttpSendRequest` immediately returned a network error on loopback. The first implementation run exposed that the PSP syscall fixture supplies the aligned 64-bit length in GPRs 8 and 9. The corrected fixture then exercised fragmented headers and responses, redirects enabled and disabled, chunked trailers, HEAD, a POST larger than the socket send buffer, close-delimited data, cancellation, and a receive timeout. It also encodes and restores a checkpoint mid-response, then reads new TCP data through the restored handle. Both tests passed on JIT and interpreter.
- Two isolated emulators exchanged HTTP over the real local WebSocket relay on JIT and interpreter. The test resolver returned the other console's virtual IPv4 address. A separate name resolved outside the virtual subnet and the TCP connection was rejected.
- Before integration with concurrent `main` changes, build, 1,106 unit tests, and 12 web server checks passed. The first directed JIT run passed `net/http/http`, `net/http/ids`, and `net/inet/offline`. The `net/inet/tcp/tcp` selector named a nonexistent fixture. The catalog lists that test as `net/inet/tcp`.
- After integrating the concurrent GPU and portable save-state changes through `628d77f5`, build, 1,109 unit tests, 12 server tests, and both relay cases on Deno passed. With the corrected selector, all four original HTTP and TCP fixtures passed on JIT, interpreter, and Wasm. The next concurrent `main` change, `0dcfe7d9`, added a journal entry only.
- The complete integration suite passed 810/810 on Deno 2.9.9 with macOS WebGPU. The six shards passed 243/243, 114/114, 114/114, 113/113, 113/113, and 113/113. The first shard includes both new relay cases.
- The pinned audit reports 417 pending pairs, with 387 unregistered, 10 local placeholders, and 20 partial local implementations. The three newly registered requests for redirect control and cancellation have guest tests. `sceHttpSendRequest` remains partial because HTTPS, proxies, and persistent connections are unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
