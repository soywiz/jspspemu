# Expose WLAN Game Mode membership and drop settings to the driver

## Changes

- The WLAN driver reports whether an ad hoc Game Mode session is active and maps a MAC address to its current member index. The earlier library exports share the same live session.
- WLAN drop-rate configuration and readback use the existing `sceNetIfhandle` fields, matching Jpcsp's forwarding between the two libraries. Null output words remain optional. Actual packet drop decisions require a separate hardware model. Jpcsp's `sceWlanIsPacketToBeDropped` always returns false and remains unresolved. [WLAN driver export history](https://pspdev.github.io/psplibdoc/modules/wlan.prx_sceWlanDrv_driver.html) · [WLAN library export history](https://pspdev.github.io/psplibdoc/modules/wlan.prx_sceWlanDrv_lib.html) · [Jpcsp ifhandle forwarding](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetIfhandle.java)
- Registered 40 firmware driver NIDs and four earlier library exports. The audit classifies the pinned Jpcsp rows that use its Java class name `sceWlan` separately from firmware imports.

## Verification

- Both guest modes first failed at the missing Game Mode query. The regression now checks the active and inactive states, live peer lookup, both firmware libraries, shared drop settings and optional output fields.
- The build, 965 unit tests, and 12 local server tests passed. The paired PSP `net/adhoc/pair/gamemodeinfo` scenario and `net/primary/ether` passed on both engines. The paired scenario verifies the underlying Game Mode lifecycle through two emulated consoles. The dedicated guest fixture verifies the WLAN driver imports.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
