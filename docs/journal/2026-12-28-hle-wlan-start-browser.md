# Preserve the WLAN browser-start setting

## Problem

Wireless profiles always reported zero for Utility parameter 23, and APCTL rejected information code 17. PSP exposes a per-profile Internet Browser setting for access points that need browser login. PPSSPP reads both values from the same APCTL field, and PSPSDK describes the four-byte APCTL result. [PSP user manual](https://fcc.report/FCC-ID/AK8PSP1001B/601567.pdf#page=23) · [PSPSDK APCTL layout](https://pspdev.github.io/pspsdk/pspnet__apctl_8h_source.html) · [Pinned PPSSPP utility](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp#L1424)

## Change

The internal Utility setter accepts zero or one in the draft profile. Copy and save operations carry the setting into the selected slot. The existing profile store validates the optional boolean and preserves compatibility with earlier profiles, whose default is off. Both Utility read paths return the saved value. APCTL reports the value from the active association's profile. PSP browser execution, authentication and service-provider profiles remain separate unfinished behavior.

## Verification

- The new guest assertions failed on both CPU engines at the unsupported setter and APCTL selector. They now pass through the usual imports. They cover invalid input, draft isolation, persistence after reopen and copy, the legacy default, the four-byte APCTL output and the profile captured at connection time.
- The real two-console LAN test passed on JavaScript JIT and interpreter. The guest set the flag through Utility, saved the profile, joined the relay and read the flag through APCTL while connected.
- The build, 1,137 unit checks and 12 web server checks passed.
- The PSP fixtures `net/inet/apscan`, `net/inet/offline` and `net/adhoc/apctlinit` passed in JavaScript JIT, interpreter and Wasm. The full unit and serving checks also passed on `a91fa96b`, which combines the HLE batch with the concurrent WebGPU update.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
