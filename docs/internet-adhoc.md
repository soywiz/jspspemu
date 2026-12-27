# Internet ad hoc (experimental)

## Play

1. Serve the whole `dist/` directory on HTTPS, including GitHub Pages, or use localhost. Build with Node 22, `npm ci` and `npm run build`. No additional deployment, account, API key or paid service is required.
2. On **each device**, choose Settings → Developer tools → PSP Ad Hoc → Internet P2P → Reload player to apply. Save progress first. Alternatively open `https://<owner>.github.io/<repo>/?adhoc=p2p`. The setting lives in the URL. Keep any game fragment after the query, as in `?adhoc=p2p#samples/sprite.pbp`.
3. Use the same game and compatible region/version. Start the game's ad hoc mode, create a group on one device and scan and join on the other. Keep both tabs active. Repeat a scan if the network is slow. Games that use automatic discovery may have both players search at once. A local Connected event alone does not mean a remote peer has joined.
4. To go back to the local WebSocket relay remove the query parameter or select WebSocket and reload. The same-origin `/adhoc` service is still required for that mode and for infrastructure LAN emulation. A static site by itself only supports the new Internet ad hoc path.

Use a modern secure-context browser with WebGPU, Web Crypto, WebSocket and WebRTC DataChannel support. In this mode the CPU runs on the page because peer connections need Window. The renderer can still use a worker when isolation and player settings permit it. This can change CPU performance. Save states remain unavailable during active networking.

## Trust and connectivity

- Public relays (`wss://relay.damus.io`, `wss://nos.lol`) can see your IP address, product topic, timing and public group metadata. Watch and GameMode announcements can include an emulated MAC. Keys are temporary. Closing the radio sends a best-effort withdrawal. Expiration controls client visibility and cannot guarantee deletion by a third party.
- Scanning alone creates no peer connection. A host accepts public join requests. Signaling uses NIP-44 v2 encryption between temporary signing identities. ICE and STUN can expose addresses to the other endpoint and STUN service. Game traffic is encrypted per WebRTC link. The host can inspect and forward guest traffic. Group names are public, and signatures authenticate keys, not people. Avoid sensitive nicknames and untrusted sessions.
- Public relays may reject, throttle, retain or drop events. There is no uptime guarantee. Players must have a working relay in common. Discovery may miss a short PSP scan window or fail if clocks differ. Network latency, background throttling and reconnects may exceed a game's own deadlines.
- The default is STUN only (`stun:stun.l.google.com:19302`). Restrictive NAT, UDP filtering, browser policy and firewalls can prevent a connection even when discovery works. There is no automatic TURN fallback or billing. Developers can explicitly pass their own relay URLs or ICE server configuration to `InternetAdhoc` when constructing the browser factory. Never package private TURN credentials in static files.
- This is a JSPspEmu protocol. Real PSP hardware, other emulator protocols, the local WebSocket relay and Internet P2P cannot join one another directly. There is no host migration. After a reload, leave and rejoin if necessary.

## Protocol

`src/hle/manager/net.ts` keeps the emulator-facing API and guest timers. The player supplies an optional transport factory. Node, Deno, default browser sessions and infrastructure retain their original network paths. Active browser objects live outside the save-state graph.

`src/html5/adhoc_directory.ts` uses the full configured PSP product bytes in a versioned Nostr topic. A subscription requests at most 64 recent kind 30078 replaceable application records and addressed ephemeral kind 24173 signaling. Records carry group, channel, BSSID, mode and availability. Heartbeats run every 20 seconds, with a 45-second lifetime. The client verifies signatures, rejects stale, duplicate and cross-product records, and limits input size and verification rate. A relay outage after connection need not stop an existing DataChannel.

`src/html5/adhoc.ts` separates explicit BSSID joins from Connect by name. Competing name-based creators use time then public key to converge. Discover watchers elect by public key when no matching host is present. A successful P2P Discover waits one emulated beacon interval after seeing a peer. Hosts update rosters over the same ordered connection as game data. Each guest has one connection to the creator, with up to 15 guests. The host checks frame sources against enrolled MACs, rejects duplicates, and routes unicast or broadcast without echo. GameMode uses the host MAC as BSSID. Departure, page hide and freeze close resources. Resume starts a fresh directory identity.

`src/html5/adhoc_channel.ts` batches ICE into an encrypted offer and answer per connection. The negotiated ordered reliable channel carries bounded JSON membership messages and binary packets with two MACs, a type byte, two 16-bit ports and up to 65,535 payload bytes. PDP preserves datagram boundaries but shares SCTP reliability and head-of-line blocking with PTP. The existing HLE implements PTP sessions, flow control, matching and GameMode. Oversized messages, sustained input overload, incomplete handshakes or an outgoing backlog above 1 MiB close the affected link.

A [Trystero room](https://trystero.dev/docs/signaling-strategies/) per product would simplify signaling but connect people who are only browsing. Separate [application records](https://github.com/nostr-protocol/nips/blob/master/78.md) and direct [WebRTC connections](https://webrtc.org/getting-started/peer-connections) allow passive scans and bound the number of guest links. The tradeoff is host bandwidth and an extra hop between guests.

## Reproduce

Run from the repository root with Chromium installed. Set `CHROMIUM` if it is outside `/usr/bin/chromium`.

```sh
git submodule update --init --recursive
npm ci
npm run build
npm run unit_test
npm run test:adhoc-browser -- --mock-rtc
PSP_PAIR=discover npm run test:adhoc-browser -- --mock-rtc
PSP_PAIR=gamemode npm run test:adhoc-browser -- --mock-rtc
npm run test:adhoc-browser
npm run integration_test -- --psp-test=net/adhoc/pair/basic_host --psp-test=net/inet/pair/lan_host
```

The browser harness loads the built page, checks the selector and launches paired upstream PSP executables in separate Chromium contexts. It instruments guest stdout for comparison with the upstream transcripts. A loopback relay replaces both public endpoints. The default browser test uses real WebRTC with host candidates only. The CI option `--mock-rtc` substitutes a local ordered channel while retaining signed discovery, encrypted signaling, membership and both PSP programs. The Deno integration command exercises the existing WebSocket implementation.

For a separate-network check, put the two devices on different connections such as home broadband and cellular. Use the same static build, verify the scanned BSSID, peer counts, two-way gameplay and peer removal, then repeat with hosting reversed. A successful local test does not establish NAT traversal. See the [verification journal](journal/2026-12-27-internet-adhoc.md) for what was actually tested.
