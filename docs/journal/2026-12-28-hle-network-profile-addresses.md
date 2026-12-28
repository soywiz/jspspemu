# Report the active PSP network profile's addresses

## Problem

The public and private network profile getters rejected the IPv4, subnet mask, gateway, and DNS fields after an infrastructure connection had obtained a lease. The APCTL query could already read those values.

## Change

The utility getters now use the same address fields as APCTL. The 16-byte guest strings carry the virtual LAN lease's IP, subnet mask, gateway, and the existing virtual DNS addresses. APCTL records the connected profile ID so an unrelated slot with the same SSID cannot return the active lease. Utility queries return an empty field while a valid profile is offline or waiting for the GotIp transition. An explicit temporary slot is distinct from the last-profile fallback. Neither the SDK nor the available PSP captures establishes the value of an inactive automatic profile's address field. [PSP utility parameter IDs](https://pspdev.github.io/pspsdk/psputility__netparam_8h_source.html) · [PSP APCTL field layout](https://pspdev.github.io/pspsdk/pspnet__apctl_8h_source.html) · [PPSSPP utility getter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp) · [Jpcsp utility getter](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java)

## Verification

- Chrome first received `ERROR_NETPARAM_BAD_PARAM` for field 5 while APCTL had a lease. On the fixed build, guest JIT code stores the profile and a fresh page runs Netconf on the interpreter. All five utility addresses match APCTL on the real local relay. A subsequent guest HTTP request reaches the configured proxy.
- Both guest engines passed the two-console relay fixture. It checks all five fields, the private getter alias, zero padding and the buffer boundary, invalid profiles and pointers, the same SSID in two slots, visibility before GotIp and after termination, and the temporary slot versus the last-profile fallback. The first fixed-build run exposed an incorrect fixture assumption about CreateNetParam. That import opens an empty draft. The corrected fixture starts with a saved directory without a draft, then creates the independent draft through CopyNetParam.
- Build, 1,117 unit tests, 12 web server checks, and seven PSP network captures on each of JIT, interpreter and Wasm passed. This uses existing exports. The pinned inventory remains at 412 reviewed candidates, including 378 unregistered, 10 placeholders, and 24 partial local implementations. Static IP and manual DNS configuration, enterprise authentication and stored credentials remain open.
- All 810 full JIT integration checks passed at `499c49a6` on Deno 2.9.9 with macOS WebGPU. The results were 243/243, 114/114, 114/114, 113/113, 113/113, and 113/113. The first shard ran the corrected two-console relay fixture. The remaining five had already started before that fixture changed. They exclude that fixture and used a byte-identical PSP worker bundle.
- A follow-up Chrome test tried to save static address `192.168.77.42` and reconnect to the local relay through Netconf. The private setter rejected the static mode field with `ERROR_NETPARAM_BAD_PARAM` before the draft could be saved. The relay currently allocates the first free address in its subnet for every console, so applying a configured IP also requires changing how it allocates addresses.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
