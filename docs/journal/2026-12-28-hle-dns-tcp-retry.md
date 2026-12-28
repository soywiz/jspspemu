# Retry a truncated PSP DNS lookup over TCP

## Problem

The manual resolver treated a truncated UDP reply like a server failure. A two-console probe resolved through the configured secondary and observed no TCP connection to the primary that sent the truncated answer.

## Change

The resolver and HTTP now retry the same query on TCP port 53 of the selected virtual LAN peer before trying another server. The retry shares the original server timeout. The reader accepts a two-byte length prefix split across segments and assembles one response up to the DNS TCP message limit. The question and transaction checks apply to both transports. The current relay still provides connections inside the virtual LAN subnet. [RFC 1035 TCP message framing](https://www.rfc-editor.org/rfc/rfc1035.html#section-4.2.2) · [RFC 7766 transport requirements](https://www.rfc-editor.org/rfc/rfc7766.html)

The TCP exchange uses the existing LAN session, acknowledgement, flow-control, and close paths. It reserves a local port without exposing a guest socket descriptor or requiring a guest `sceNetInetInit` call. Finishing, cancelling, or dropping the link releases that reservation.

## Verification

- Both guest engines passed the two-console relay probe. The primary returns a truncated UDP response, checks the TCP query, then sends a response larger than 4 KiB with a split length prefix. The guest resolver and HTTP receive the answer without querying the gateway. The fixture also verifies async cancellation, a lookup after `sceNetInetTerm`, and selection of the secondary when the primary refuses TCP.
- Chrome reloads the saved profile and resolves a guest name through the configured peer. A localhost observer sees the same DNS query ID on UDP and TCP and no lookup at the virtual gateway.
- Build, 1,124 unit tests, 12 web server checks, and seven PSP network captures on each of JIT, interpreter and Wasm passed. The pinned inventory remains at 412 reviewed candidates because this change completes another transport case behind the existing resolver imports.
- The six full JIT shards from the DNS checkpoint passed 809/810 initially on Deno 2.9.9 with macOS WebGPU. The results were 243/243, 113/114, 114/114, 113/113, 113/113, and 113/113. In `threads/scheduling/callcosts`, the lower-priority thread received 50–90% of a mono ATRAC decode interval. The capture expects more than 90%. The same bundle passed the capture in isolation. After rebasing onto the concurrent savedata change, the DNS source remained identical and all 1,125 unit tests and 12 web server checks passed on `2b86e084`. [Earlier scheduling results](2026-12-28-hle-static-wlan-address.md)
- A follow-up cache fixture attempted to initialize the PSP HTTP cache and use a cacheable response for a second guest GET. Both CPU engines stopped at the missing `sceHttpInitCache` import before issuing the requests. [PSP HTTP cache API](https://pspdev.github.io/pspsdk/psphttp_8h.html)

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
