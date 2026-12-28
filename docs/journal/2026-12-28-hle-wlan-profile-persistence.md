# Save PSP WLAN profiles across browser launches

## Change

The saved WLAN slots now persist in an IndexedDB database scoped to the emulated console's storage key. The first profile query or APCTL initialization loads the directory. Creating, copying to a saved slot, and deleting return success after the transaction completes. The relevant guest imports use a single read/write transaction per change, including the slot-existence check. If two tabs create the same slot, the first commit wins and both instances can subsequently read it. A failed write returns the guest I/O error and leaves the saved slot unchanged. [IndexedDB transaction scheduling](https://w3c.github.io/IndexedDB/#transaction-scheduling)

The temporary slot zero stays in guest session memory. The database records deletions so a removed default profile stays removed after a reload. Browser storage is isolated by console key. Headless mode retains its in-memory profile behavior. The list persists the implemented name, SSID, and proxy fields. The latest network selection, enterprise settings, static IP and DNS writes, and the physical PSP registry file format remain open.

## Verification

- The Chrome regression initially returned `ERROR_NETPARAM_BAD_NETCONF` while reading the saved slot in a new emulator instance after reload. It now writes a profile through the private guest SDK imports on JIT, reloads the document, and connects to the real localhost WebSocket relay through APCTL on the interpreter. The proxy sees the original HTTP request target and host. The same check passes with the interpreter running in a dedicated browser worker.
- The browser probe also verifies that a separate console key has an empty profile directory, that a temporary edit made after saving stays private to the original runtime, and that deletion survives a second reload. Two tabs race to create the same slot. One call succeeds, the other returns the existing-profile error, and both can query the slot afterward.
- A separate Chrome probe set the latest profile to 4, then reloaded the page. The saved slot remained available, while `sceUtilityGetNetParamLatestID` returned the default 1. Jpcsp shares that selection with the system registry key `/CONFIG/NETWORK/INFRASTRUCTURE/latest_id`. [Jpcsp registry reference](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceReg.java)
- The JIT and interpreter unit fixtures exercise real guest imports with the storage adapter. They check profile and proxy data after restarting, deletion of a saved profile and a seeded default, and rollback of failed create and delete operations. Build, 1,114 unit tests, and 12 web server checks passed. Seven original PSP captures passed on each of JIT, interpreter, and Wasm, including HTTP, Inet, APCTL, and the paired infrastructure LAN.
- The six full JIT shards at `ec002d88` passed 809/810 initially on Deno 2.9.9 with macOS WebGPU. The results were 243/243, 114/114, 113/114, 113/113, 113/113, and 113/113. One of the eight 4 + 4 byte trials in `net/adhoc/pair/ptpsegments` read both sends together. The same bundle passed the pair in isolation, using the `net/adhoc/pair/ptpsegments_host` selector.
- The pinned PPSSPP and Jpcsp audit remains at 412 reviewed pending pairs. It includes 378 unregistered pairs, 10 local placeholders, and 24 partial local implementations. The profile storage change completes behavior behind the existing firmware exports.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
