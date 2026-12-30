# Discover UPnP gateways on the PSP infrastructure LAN

## Problem

The European Ace Combat Joint Assault executable (`ULES01408`) starts UPnP before connecting to infrastructure and stops it during network shutdown. Its diagnostic routine displays the first three words from `sceNetUpnpGetNatInfo` as UPnP status, STUN status and NAT type. It passes the fourth word to its IPv4 formatter. Both pinned emulators leave these calls inert. [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNet.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetUpnp.java)

## Change

The five imports now reserve and release the requested guest pool and manage SSDP discovery across infrastructure association and shutdown. The relay delivers SSDP multicast only within the console's virtual access point. The discovery client reads a bounded HTTP description from the responding peer and checks for an Internet Gateway Device with a WAN IP or PPP connection service. It reports unchecked, absent or discovered and releases outstanding discovery traffic when the guest stops UPnP. [UPnP discovery specification](https://upnp.org/specs/arch/UPnP-arch-DeviceArchitecture-v1.1.pdf#page=37) · [Internet Gateway Device specification](https://upnp.org/specs/gw/UPnP-gw-InternetGatewayDevice-v1-Device.pdf#page=7)

The UPnP numeric status values follow the analogous PS3 network information record pending a physical PSP capture. The PSP's worker priority and exact lifecycle errors are also unverified. STUN and IPv4 mapping fields remain unknown. The gateway check performs read-only discovery. Port mapping and forwarding through a physical router remain outside the current virtual LAN path. [RPCS3 network information declarations](https://github.com/RPCS3/rpcs3/blob/master/rpcs3/Emu/Cell/Modules/cellNetCtl.h)

## Verification

- The new two-console regression failed on the explicit unimplemented export before the change. It passed on JavaScript JIT, the interpreter and Wasm after the implementation. It verifies pre-connect start, a genuine SSDP request, rejection of a description URL on another host, a guest TCP descriptor exchange, the 16-byte result, cancellation, timeout, link loss and pool reuse.
- The first implementation used the guest HTTP request entry internally. Its TCP connection reached the fixture server, but the guest wait queue discarded the background client's waiter because the initiating thread had already returned. The fix uses the independent LAN TCP client and the shared HTTP response parser.
- The original Ace Combat Joint Assault startup routine at `0x0897C178` and teardown at `0x0897C2C4` reached the real UPnP imports on all three engines. Calling the retail NAT-info import between the routines produced the four unchecked values with no LAN. Calling it after teardown returned the uninitialized result. The retail runner used the normal HTTPS engine for the game's preceding setup calls. The standalone temporary bundle initially failed to resolve that dependency and was rebuilt next to the repository's installed dependencies.
- Production build, 1,575 unit tests and 14 web server tests passed. The nine two-console UPnP, HTTP and Matching2 regressions passed. The captured tests for paired infrastructure LAN, APCTL initialization, HTTP and NP ticket parsing passed on all three engines.
- The audit still contains 550 pending pairs. The five UPnP pairs are partial local implementations and the pending registry contains no unregistered pair.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
