# Apply PSP manual DNS settings to resolver and HTTP requests

## Problem

The private utility setter rejected the manual DNS flag and both server addresses. The guest resolver and HTTP always used the virtual gateway, even for a profile that needed a specific server.

## Change

The guest can edit manual DNS in the draft and save it alongside either DHCP or static IPv4 settings. The utility getter returns the saved values before connecting, and APCTL reports the active connection's values. Both guest resolver and HTTP requests use the APCTL profile selected at association time. The virtual gateway uses the relay's existing resolver. A different reachable server in the virtual LAN receives a unicast DNS datagram. The configured secondary is tried on a primary timeout or retryable response. A negative name result completes the lookup. [PSP network parameter IDs](https://pspdev.github.io/pspsdk/psputility__netparam_8h_source.html) · [DNS message and UDP transport format](https://www.rfc-editor.org/rfc/rfc1035.html)

The manual path recognizes IPv4, reverse lookups, and alias chains carried in the reply. It matches the source address and port, transaction ID, and original question before accepting an answer. Internal UDP reservations share the Inet port allocator and are released on cancellation or disconnection. The relay can reach DNS peers inside the active virtual subnet. It does not provide direct routes to external servers, and a truncated UDP reply can try the secondary. TCP retry and physical PSP error and timing comparisons remain open.

## Verification

- Chrome originally returned `ERROR_NETPARAM_BAD_PARAM` for field 8. The fixed build saves manual DNS through the guest JIT, reloads the document, and restores the profile through Netconf on the interpreter. The utility and APCTL report the same addresses. A guest lookup reaches the configured virtual gateway and reads its response. The replay passes with both DHCP and static IPv4.
- In the two-console relay fixture, both CPU engines send real DNS packets to a selected peer. The fixture checks IPv4, PTR, a compressed CNAME chain, secondary lookup after a server error or timeout, a terminal negative response, cancellation, and use of the manual peer by a guest HTTP request. Automatic lookup requests earlier in the fixture still go through the gateway.
- Unit tests cover the DNS reply identity and bounds checks, a truncated reply, persistent server addresses, older profiles, and isolation of draft edits. Build, 1,121 unit tests, 12 web server checks, and seven PSP network captures on each of JIT, interpreter and Wasm passed. The pinned audit remains at 412 reviewed candidates, including 378 unregistered, 10 local placeholders, and 24 partial local implementations. The utility getter remains partial for other profile data, including credentials.
- The six full JIT shards passed 810/810 on Deno 2.9.9 with macOS WebGPU. The results were 243/243, 114/114, 114/114, 113/113, 113/113, and 113/113. The source matches the HLE change published in `704c0e6b`, which is based on two additional Wasm optimization commits. All seven PSP network captures passed again with that Wasm revision.
- A follow-up two-console probe returned a DNS datagram with the truncation flag set. The query resolved through the configured secondary, and an observer on the primary peer saw no TCP connection to port 53. This reproduces the remaining transport gap. [DNS over TCP requirements](https://www.rfc-editor.org/rfc/rfc7766.html)

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
