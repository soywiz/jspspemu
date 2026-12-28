# Route PSP HTTP through a manually configured virtual proxy

## Change

`sceHttpSetProxy` and `sceHttpGetProxy` use the PSP SDK argument layout, including the 16-bit output port. A template's setting is inherited by new connections. Enabling a manual proxy directs the guest TCP connection and DNS lookup to that proxy and uses the absolute HTTP request target with the original `Host` value. The proxy uses the same guest loopback and infrastructure routes as a direct request. Changing the setting closes the connection's idle socket. Reuse requires the same target origin and the same proxy setting. [PSP SDK proxy imports](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [HTTP/1.1 request-target forms](https://www.rfc-editor.org/rfc/rfc9112.html#name-request-target)

Automatic mode retains the guest setting but selects a direct connection because the current wireless profiles provide no proxy configuration. HTTPS tunnelling remains pending.

## Verification

- The guest regression first failed at the missing `sceHttpSetProxy` export. JIT and interpreter fixtures now check the getter's 16-bit port and terminated hostname, untouched outputs for a short buffer, forwarding to a listening guest socket with an absolute URI, closing the pooled socket when disabling the proxy, and the original offline DNS result on the restored direct route.
- Across the real localhost relay, the guest resolved the manual proxy's virtual address and sent the original destination in the request line. The resolver recorded only the proxy lookup for that exchange. Both JIT and interpreter cases passed.
- Build, 1,109 unit tests, and 12 web server checks passed. `net/http/http`, `net/http/ids`, `net/inet/offline`, and `net/inet/tcp` passed on JIT, interpreter, and Wasm before integrating the concurrent browser Wasm changes.
- After rebasing onto the shared worker and VFPU SIMD changes, the published code at `5e725502` passed the build, 1,112 unit tests, 12 web server checks, and all four PSP network fixtures on JIT, interpreter, and Wasm.
- The six full JIT shards on the shared-worker rebase before the VFPU SIMD update passed 809/810 initially, including both real localhost relay cases. The shard results were 243/243, 113/114, 114/114, 113/113, 113/113, and 113/113. `threads/scheduling/callcosts` reproduced the earlier timing difference in the second mono ATRAC decode. The slower-priority thread received 50–90% of the interval, versus the captured expectation of more than 90%. An isolated rerun of the same bundle passed. [Earlier timing difference](2026-12-28-hle-power-and-codec-checkpoint.md)
- The pinned audit reports 413 reviewed pending pairs, with 382 unregistered, 10 local placeholders, and 21 registered partial implementations. Across the 2,334 reference candidates, the same scanner measured 1,018 unregistered pairs at the start of recovery and 382 at `5e725502`. The current runtime resolves 644 of the 658 pairs in the historical recovery inventory. `sceHttpGetProxy` is registered and verified by guest code. `sceHttpSetProxy` stays partial because automatic profile configuration is unavailable. No physical PSP capture of proxy mode transitions was available.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
