# Gather contiguous packet headers from PSP network fragments

## Problem

The interface driver lacked `sceNetMPullup`, which gathers a packet prefix into contiguous memory. The firmware reset, setter and query for the four buffer configuration words were also missing. Ridge Racer imports the reset through its original PSP network library.

## Change

Pullup reuses an inline head when the firmware capacity check permits it. Otherwise it allocates a head, moves the packet header and retains the unconsumed suffix. It uses the second configuration word as the minimum size of each copy, subject to the available data and capacity. A short chain or allocation failure releases the original fragments. The release continuation resumes the operation after an external storage callback and preserves the configured copy limit across saved states.

The three configuration NIDs are exported through both firmware libraries. The query accepts individually omitted outputs and validates every requested output before writing. The first successful public HLE `sceNetInit` resets any existing configuration, matching the reset the original network library invokes during initialization. Repeating an already initialized HLE call keeps its existing lifecycle behavior.

## Verification

- The new guest regression failed against the previous commit because the configuration exports were missing. It now covers the ABI aliases, optional pointers, the public HLE initialization reset, configured extra copy, allocation of a replacement head and reclamation of a short chain. The external-storage regression also verifies that a blocked pullup resumes with the unconsumed suffix.
- The local Ridge Racer `ifhandle.prx` and HLE agree on 256 deterministic buffer-layout cases on each of JIT, interpreter and Wasm. Separate cases verified the strict inline capacity check, the replacement header, retained packet metadata, allocation failure and external release callback arguments.
- Ridge Racer's original `pspnet.prx` ran its public initialization and shutdown with the original driver and with HLE on all three engines. Its initialization reset the four configured words and its device worker still registered and consumed the expected events.
- The checkpoint was rebased onto the concurrent WebKit graphics change. The production build, 1,631 unit tests and 14 local server tests passed on that base. Nine PSP autotests passed on each CPU backend, covering memory pools, callbacks, offline Inet, Ad Hoc and line rendering.
- The pinned reference audit lists 572 pending library/NID pairs and zero unregistered. Two new partial rows track pullup across both libraries. Release callbacks from a hardware interrupt remain unsupported. The game checks exercised the original network modules. A complete multiplayer session remains unverified.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
