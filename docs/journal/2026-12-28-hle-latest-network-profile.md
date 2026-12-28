# Restore the last selected PSP network profile

## Problem

Chrome kept saved WLAN slots across a reload, but setting the latest slot to 4 and opening a fresh emulator returned the default ID of 1. Netconf's last-access-point action and the slot-zero fallback used the same temporary field.

## Change

The network selection now uses the integer at `/CONFIG/NETWORK/INFRASTRUCTURE/latest_id` in the system registry. The private utility setter saves that key in one transaction and publishes the new value to the live registry after the commit. The guest registry APIs can read and write the same key. Guest writes through `sceRegSetKeyValue` become durable when the category is flushed. The utility getter, slot zero when it has no draft, and Netconf's last-access-point action all read that selection. Netconf saves the selected profile after a successful association and reports a storage failure in the dialog result. [Jpcsp registry reference](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceReg.java) · [PPSSPP utility reference](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp)

A registry from a previous build gains the infrastructure key on first use. A prior save state's latest selection supplies the fallback until a registry value is available. The initial default remains 1, matching the existing behavior and PPSSPP. Physical PSP results for the default and the timing of the registry write remain unavailable.

## Verification

- The original Chrome probe failed after a fresh page loaded the saved profile and returned latest ID 1. On the fixed build, guest JIT code saves slot 4, the page reloads, and guest interpreter code runs Netconf without an explicit APCTL connect. The real local relay assigns a lease and the guest HTTP request reaches the selected profile's proxy. The public getter, integer registry key, and slot-zero profile lookup agree. Console isolation, persisted deletion, and a cross-tab create race also pass.
- The JIT and interpreter fixtures cover older registry data and save-state selection, updates through both guest interfaces, fallback from an empty draft, reopening the registry, preserving unrelated keys, and rollback after a failed transaction. The Netconf fixture verifies that completing the association records the profile used for that connection.
- Build, 1,116 unit tests, and 12 web server checks passed. Seven original PSP network captures passed on each of JIT, interpreter, and Wasm, including HTTP, Inet, APCTL, and the paired infrastructure LAN.
- The six full JIT shards at `2b8a1d03` passed 809/810 initially on Deno 2.9.9 with macOS WebGPU. The results were 242/243, 114/114, 114/114, 113/113, 113/113, and 113/113. The `threads/scheduling/scheduling` capture differed in vblank and thread result ordering from line 15. The same bundle passed the capture in isolation. [Earlier scheduling results](2026-12-28-hle-loadcore-full-interpreter.md)
- This change uses existing firmware exports. The pinned inventory remains at 412 reviewed candidates, including 378 unregistered, 10 placeholders, and 24 partial local implementations. The network profile records still cover the fields in the current WLAN implementation.
- A follow-up Chrome probe confirmed a remaining guest API gap. After Netconf reached GotIp over the local relay, `sceNetApctlGetInfo` returned a real leased IPv4 address. Querying the connected profile's IP with `sceUtilityGetNetParam(4, 5, …)` returned `ERROR_NETPARAM_BAD_PARAM`. Both references expose address fields through the utility getter. [PSP network parameter IDs](https://pspdev.github.io/pspsdk/psputility__netparam_8h_source.html)

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
