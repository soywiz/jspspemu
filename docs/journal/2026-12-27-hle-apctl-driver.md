# Access point scanning through the firmware driver library

## Change

- Added the five `sceNetApctl_lib` imports for scans, descriptor queries and internal callback registration and removal. They share the configured access points, guest scan clock and callback worker already used by the game library. Internal handlers use the larger reference table, with the existing two-handler limit for game calls.
- Kept the five driver NIDs scoped to `sceNetApctl_lib`. The first port registered them in both libraries as PPSSPP does. The hardware output for `net/inet/offline` rejected the game-library imports with `8002013A`. Retaining that rejection restored the fixture and identifies five false positives in the raw pending candidate list for `sceNetApctl`.

## Verification

- Two real MIPS import tests verify scan timing, the returned descriptor, delivery of the two scan events and internal handler removal on JIT and interpreter. An assertion checks that the driver NIDs cannot resolve in the game library.
- Build, 787 Node tests, 12 local server tests and six paired PSP cases passed. The cases include both scan fixtures, the offline rejection fixture, network timing and both ad hoc access-point cases.
- The pinned audit reports 750 unresolved candidates. The current scope leaves secondary internal handler behavior and PS3 association unverified.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
