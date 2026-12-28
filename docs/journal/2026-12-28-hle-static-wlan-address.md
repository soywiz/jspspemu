# Apply saved PSP static IPv4 profiles to the virtual LAN

## Problem

The private utility setter rejected static IPv4 mode and address fields. The relay allocated automatic leases to every console, leaving no path to apply a manually configured address.

## Change

The guest can select DHCP or static IPv4 and edit the address, mask, and gateway in the temporary profile. Copies to a saved slot keep those settings across browser launches. The utility getter returns the configured static values even while the slot is offline. Existing profiles without address settings retain DHCP. [PSP utility parameter IDs](https://pspdev.github.io/pspsdk/psputility__netparam_8h_source.html) · [PPSSPP utility getter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp) · [Jpcsp utility getter](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java)

APCTL requests the complete static configuration when joining the virtual LAN. The relay reserves the address within the access point's room. It requires the room's subnet mask and gateway and rejects reserved or occupied addresses. APCTL reaches GotIp only after the relay confirms all three values. A relay that only offers automatic addresses therefore leaves the guest disconnected if its offer differs. The emulated relay provides one routed subnet per room. PPPoE and manual DNS remain pending, and physical PSP timing and error codes for incompatible profiles are unverified.

## Verification

- Chrome originally reported `ERROR_NETPARAM_BAD_PARAM` when selecting static mode. On the fixed browser build, guest JIT code saved `192.168.77.42`, a fresh document restored it, and Netconf on the interpreter joined the actual localhost relay using that address. The utility and APCTL address fields agree, and the proxy still receives the guest HTTP request.
- The two-console fixture passed on JIT and interpreter. After a DHCP connection and a static reconnect, the server's guest `sceNetInetGetpeername` reports `192.168.77.42` for the TCP request. Another guest cannot claim that address until the first disconnects. The same fixture verifies rejection of an automatic offer from a relay without static support, as well as an incomplete profile.
- Both guest unit fixtures check persistence of all three address fields, invalid inputs, copy isolation and compatibility with older slots. Build, 1,117 unit tests, 12 web server checks, and seven PSP network captures on each of JIT, interpreter and Wasm passed. This change uses existing exports, so the inventory remains at 412 reviewed candidates, including 378 unregistered, 10 local placeholders, and 24 partial local implementations.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
