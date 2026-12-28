# Route PSP HTTP through the connected network profile

## Change

`sceHttpSetProxy` in automatic mode now uses the proxy of the profile that completed APCTL association. The virtual TCP client connects to that proxy and sends the absolute HTTP request target with the original `Host`. Without an enabled proxy in the connected profile, automatic mode uses the direct route. A missing or invalid endpoint in an enabled profile returns the PSP invalid-parameter error. Persistent sockets are matched against the target origin and the proxy endpoint. `sceHttpGetProxy` exposes the selected host and 16-bit port. [PSP SDK HTTP API](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [Sony browser proxy settings](https://manuals.playstation.net/document/en/psp/current/network/browser/settings.html)

The guest can create, edit, copy and delete profiles through `sceUtility_netparam_internal`. The SDK NIDs and published firmware aliases use the correct private library. Writes edit the temporary profile zero, and copies keep that profile independent of the saved destination. APCTL snapshots the settings when it joins, exposes the profile name and three proxy fields, and releases them on disconnect. The profile format still accepts the existing SSID-only records. [PSP SDK profile API](https://pspdev.github.io/pspsdk/psputility__netparam_8h.html) · [PSP SDK private import table](https://github.com/pspdev/pspsdk/blob/master/src/utility/sceUtility_netparam_internal.S) · [Firmware alias catalog](https://pspdev.github.io/psplibdoc/modules/utility.prx_sceUtility_netparam_internal.html) · [PSP APCTL field layout](https://pspdev.github.io/pspsdk/pspnet__apctl_8h_source.html)

Profile writes currently cover name, SSID, and the proxy flag, host, and port within the emulator instance. Persistence across a browser reload, enterprise parameters, and static IP and DNS writes remain open. The public utility port follows the SDK's `netData` integer layout. The APCTL port follows the SDK's 16-bit field layout. The references disagree on the utility port width. Physical PSP results for the automatic getter and profile write errors are unavailable.

## Verification

- The guest relay regression first failed on the missing firmware 6.60 create-profile import. It now creates and copies a proxy profile through guest code, joins the localhost relay through APCTL, checks the active profile and exact proxy output widths, and confirms that DNS resolves the proxy only. Two HTTP requests use the same guest socket. When disabling the proxy, the first assertion expected a generic HTTP failure. The direct query reached the resolver and returned `INVALID_HOST`, consistent with the HTTP client's existing DNS error handling. The test now checks that exact result and verifies that the idle proxy socket closed.
- After disconnecting and associating with a legacy SSID-only profile, the relay sees the direct request target even with automatic mode selected. Both JIT and interpreter cases pass. The guest unit fixture also covers the SDK create, copy, edit, and delete imports, the full 32-byte SSID, and the private library namespace.
- Build, 1,112 unit tests, and 12 web server checks passed. Seven PSP captures passed on each of JIT, interpreter, and Wasm, including HTTP, Inet, AP scans, APCTL, and the paired infrastructure LAN. The PSPLibDoc firmware export tables identify the new profile NIDs. Jpcsp lists the 6.60 entries as unimplemented members of its `sceUtility` source class.
- A runtime check matched all 44 registrations to the private library, implementation name, and firmware mapping. Chrome also passed the real WebSocket relay probe with both JIT and interpreter. Two guest emulators associated through APCTL and the proxy received the original absolute request target and `Host` header.
- The six full JIT integration shards passed 810 of 810 on Deno 2.9.9 with macOS WebGPU. The results were 243/243, 114/114, 114/114, 113/113, 113/113, and 113/113. The source matches published commit `9bde8a7f`.
- The pinned audit reports 412 pending pairs, with 378 unregistered, 10 local placeholders, and 24 partial local implementations. The automatic proxy completed the reviewed proxy-setting gap. The audit now explicitly tracks the two getters that still cover only part of the APCTL and utility parameter ABI. The profile-management imports and firmware aliases are additional runtime registrations in their documented namespace.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
