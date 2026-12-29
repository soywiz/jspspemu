# Preserve guest WLAN authentication settings

## Problem

The public profile getter rejected WEP, WPA and 802.1X credential requests, and the private draft editor could not store those values. PPSSPP and Jpcsp identify the selectors but substitute test strings for the credentials. The SDK documents the private edit of slot zero and the independent copy to a saved slot. [PSP SDK profile API](https://pspdev.github.io/pspsdk/psputility__netparam_8h.html) · [PSP firmware export catalog](https://pspdev.github.io/psplibdoc/modules/utility.prx_sceUtility_netparam_internal.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java)

## Change

`sceUtilityGetNetParam` and its private alias return the security mode, 802.1X mode and login, WPA key format and key, and WEP key stored in the selected profile. Both tested setter revisions accept those fields in the draft. The profile store validates the saved values and clones credential bytes when it copies a profile. Older records without authentication fields still load. The profile getter uses the virtual access point's mode as a fallback and returns open for profiles with neither a stored mode nor a matching access point.

The HLE accepts bounded strings, preserves their bytes, and writes a terminator. It uses the SDK's 128-byte net-data size for login strings and makes room for the common 26-digit WEP and 64-digit WPA representations. The references disagree on credential output widths. Physical PSP buffer widths, mode validation, and wireless authentication are outside this storage implementation. The public getter and the covered setters remain partial in the audit.

## Verification

- The new regression initially failed with `ERROR_NETPARAM_BAD_PARAM` in all three backends. It now checks the public and private imports, a reload from a shared profile store, empty credentials, byte boundaries, and rejection of invalid input. Two pre-existing assertions that expected the old missing-field errors now check the new results and verify that an unknown selector still fails.
- The production build passed. All 1,339 unit cases and 12 serving checks passed. All 12 profile tests passed in Chrome using native IndexedDB.
- A MIPS ELF using actual import tables passed in Node headless mode on JavaScript dynarec, interpreter, and Wasm. It checks firmware NID aliases, independent draft and saved slots, invalid options and output pointer validation. The first pointer probe used a deleted slot and therefore received the missing-profile error before pointer validation. The final ELF checks both outcomes.
- Five captured PSP fixtures passed per backend, covering system parameters, APCTL initialization and operation, and TCP sizes and timing. The initial sandboxed run could not bind a loopback port. The rerun used loopback access.
- The pinned audit reports 437 pending pairs, of which 323 are unregistered, 111 have partial local behavior, and three are local placeholders. This batch adds review records for the two already registered setter revisions.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
