# Send and receive WLAN driver Game Mode packets

## Changes

- The WLAN driver and its earlier library send Game Mode data through the existing ad hoc radio scheduler and receive per-member data through the same transport as the public Game Mode calls. The reference driver uses 256-byte member images, a receive flag, and a 64-bit timestamp. The HLE bounds writes to the requested buffer and the caller's optional information record. It returns the WLAN error outside an active session. [Jpcsp WLAN Game Mode](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceWlan.java) · [Firmware driver exports](https://pspdev.github.io/psplibdoc/modules/wlan.prx_sceWlanDrv_driver.html)
- The existing radio slot timing also drives driver-only transmission. When a public Game Mode master owns the image the driver can update its bytes within that allocation. Firmware RF retry behavior and the first send parameter remain unverified.

## Verification

- Both guest modes first failed at the missing 6.60 send import. Two emulated consoles now exchange a driver packet over an in-process network transport. The regression checks pre-packet state, reception through both firmware libraries, invalid members and sizes, output length, receive flag and timestamp, and the error after session teardown.
- The build, 967 unit tests, and 12 local server tests passed. The paired PSP scenarios `net/adhoc/pair/gamemode` and `net/adhoc/pair/gamemodeinfo` passed on both engines and verify the existing public Game Mode path. The two-console guest regression exercises the new driver imports directly.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
