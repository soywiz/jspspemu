# Internet ad hoc on a static player

## Problem

The existing PSP ad hoc implementation depended on a same-origin WebSocket relay. Pages cannot run that service. Discovery also needs to fit the guest scan window without establishing WebRTC connections to everyone browsing a product.

## Change

The browser can opt into a signed, expiring Nostr directory and encrypted offer/answer exchange. Each participant uses one ordered binary DataChannel to the creator, who maintains the roster and forwards packets. The existing HLE retains its PSP callbacks, packet handling and guest clock. The player keeps the CPU in Window in P2P mode. The normal worker paths, WebSocket server and infrastructure LAN are unchanged. See [setup and protocol](../internet-adhoc.md).

## Investigation notes

- The first Chromium run failed in WebGPU shader compilation. Selecting software Vulkan and SwiftShader explicitly allowed the static player to launch paired PSP executables.
- The initial Discover run missed a client that finished and left between host polls. The upstream host polls at 100 ms. Waiting one 102.4 ms guest beacon before reporting P2P discovery success let both sides observe membership. Both the existing-host and simultaneous-search phases then matched the upstream transcripts.
- The real browser test exchanged encrypted offers and answers through the local relay. Both descriptions had zero candidates and the host reported zero peers. This Chromium installation has the managed WebRtcIPHandling policy set to disable_non_proxied_udp. The test retains a real ICE path for unrestricted machines and an explicit mock channel for deterministic CI coverage.

## Verification

- Based on main at `339eb02b`. Checked locked npm installation, static build, 696 unit tests and 12 serving tests. The standalone Node entry point also ran the upstream PDP executable.
- Deno passed all 71 enabled network cases (including paired WebSocket and infrastructure LAN tests). Rechecked the slow Discover pair and the basic pair after the guest timing change, both passed.
- Verified the selector and URL reload through the built page. Two isolated Chromium contexts running the upstream `basic`, `discover` and `gamemode` pairs with a local directory and mock ordered channel matched all six PSP reference outputs. This includes BSSID, peers, broadcast, unicast, PTP stream transfer and close, discovery election, GameMode replication and departure.
- No public announcements were sent. Actual SCTP delivery, public relay acceptance, STUN connectivity, distinct networks, restrictive NAT and commercial games remain unverified. Network latency, host loss and browser lifecycle throttling remain compatibility risks.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model GPT-6
