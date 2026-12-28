# Implement the PSP HTTP response cache lifecycle

## Problem

JSPspEmu lacked the four public `sceHttp` exports for starting, ending, enabling and disabling its response cache. The pinned PPSSPP handlers track initialization and log option calls. The pinned Jpcsp handlers are placeholders. The PSP SDK declares the cache limit and the template or connection option IDs. [PSP SDK HTTP API](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [PSP firmware export list](https://pspdev.github.io/psplibdoc/modules/libhttp.prx_sceHttp.html)

## Change

The cache keeps complete HTTP 200 GET responses with an explicit freshness lifetime. It serves fresh GET and HEAD requests by URL, proxy endpoint and `Vary` fields. The original guest reads still stream over TCP. An eligible response enters the cache when the guest reads the complete body. Cache hits report the elapsed `Age`. Successful POST responses invalidate the affected URL and same-origin locations. The requested capacity limits the accounted metadata, completed bodies and active captures. The cache evicts least recently used entries as space is needed. [HTTP caching rules](https://www.rfc-editor.org/rfc/rfc9111.html)

The cache skips requests with credentials, cookies, conditions or ranges, and responses with `Set-Cookie`. It fetches expired responses from the origin. Conditional revalidation and heuristic freshness are outside the implemented policy. The guest capacity currently bounds emulator-side storage, and its hardware heap effects remain unverified. The undocumented `sceHttpSetCacheContentLengthMaxSize` firmware export still needs an ABI reference.

## Verification

- The pre-change guest fixture failed at `sceHttpInitCache` (`A6800C34`) on JIT and interpreter. After the change both backends passed the two-console TCP regression. It checks startup errors, actual GET and HEAD cache hits, `Vary`, expiry, `no-store`, POST invalidation, connection bypass, termination and capacity eviction.
- In Chrome, both CPU modes fetched a cacheable response over guest loopback TCP and read the complete body again after closing the listening socket.
- The pinned-reference audit found 408 remaining rows after counting the four working exports. It reported 374 unregistered pairs, 10 local placeholders and 24 partial local implementations. The four cache NIDs were absent from the pending inventory.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
