# Implement the legacy access point dialog imports

## Problem

Nine local PSP titles import functions from `sceNetApDialogDummy`. The library was absent from the pinned emulator reference inventory and JSPspEmu left those imports unresolved. Test Drive Unlimited and LittleBigPlanet ship their own versions of the module. Running both through the normal loader showed that they create a temporary WLAN profile, start APCTL and poll two words for phase and error.

## Change

Implement initialization, connection, status and termination for the four dialog NIDs. The connection request fills temporary profile zero with network, address, DNS and proxy parameters and starts the same APCTL used by other guest network software. The dialog owns an internal APCTL handler and releases it on termination. The utility's legacy create and delete calls now support slot zero in memory. Add the network `memcpy` export and alias used by the original dialog to copy its SSID.

## Verification

- Both original disc PRXs and both games' HLE imports were tested on the JavaScript dynarec, interpreter and Wasm against the same local relay. All six comparisons matched through DHCP, manual DNS, a connection already in progress, an existing connection, disconnection, a missing access point and repeated termination. The first native replay exposed the unresolved `sceNet_lib` copy, which left the SSID buffer uninitialized. Completing that export and the temporary slot lifecycle enabled the original module to connect.
- Guest regressions verify the eight-byte state output and its write boundary, static address and proxy fields, guest storage of WPA parameters, an independent saved profile, and callback removal. The binary-copy test includes an embedded zero and checks the byte after the destination.
- The production build, 1,681 unit tests and 14 server tests passed on top of `07566ee9`. Five APCTL, Inet and Ethernet PSP captures passed per CPU backend. The pinned audit records 562 pending pairs and zero unregistered exports in scope. The additional pending pair is the newly tracked Connect export. PPPoE, physical WLAN authentication and exact firmware timing remain open. [PSP library export list](https://www.psdevwiki.com/ps3/PSP_Emulation) · [PSPSDK network module loader](https://github.com/pspdev/pspsdk/blob/master/src/sdk/inethelper.c)

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
