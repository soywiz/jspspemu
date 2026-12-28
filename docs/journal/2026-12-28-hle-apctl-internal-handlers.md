# Implement PSP access point internal callbacks and information query

## Changes

- Implemented `A7BB73DF` and `6F5D2981` in `sceNetApctl`. Both use the existing internal callback capacity and the access point event thread. The two-slot game handler limit still applies to game handler calls.
- Implemented `4C19731F` in `sceNetApctl_lib2` using the connection information returned by the existing access point manager. The pinned references and PSP import fixture group this NID with the game library. PSPLibDoc's firmware export tables place it in `sceNetApctl_lib2` beginning in 6.00 and the callback pair in `sceNetApctl` beginning in 2.00. [Game library](https://pspdev.github.io/psplibdoc/modules/pspnet_apctl.prx_sceNetApctl.html) [Second driver library](https://pspdev.github.io/psplibdoc/modules/pspnet_apctl.prx_sceNetApctl_lib2.html)
- The inventory records the unused reference callback sentinel, the no-op handler operation, and the partial PS3 connection variant. Both pinned implementations ignore that variant's PS3 MAC argument.

## Verification

- Guest import tests failed on the missing firmware library before the fix. On both backends they now observe scan events on a third internal callback, remove the callback, then read the current BSSID through the private query. Invalid handlers and information codes are checked.
- The build, 915 unit tests, and 12 local server tests passed. `net/adhoc/apctl`, `net/adhoc/apctlinit`, `net/inet/apscan`, and `net/inet/apscan2` passed on the JIT and interpreter. Those captures exercise neighboring APCTL behavior. The exact private handler capacity on PSP hardware remains unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
