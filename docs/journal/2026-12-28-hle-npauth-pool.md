# Reserve the NP Auth pool in guest memory

## Changes

- Replaced the NP Auth initialization and termination placeholders with a real guest RAM reservation and release. The statistics import writes the three-word pool record with the 32-byte overhead used by PPSSPP. Usage remains zero while the pool is idle. Its allocation and errors are independent of NP Matching2. [PPSSPP NP Auth pool](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp.cpp) · [Jpcsp NP Auth](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpAuth.java)
- The pool lifecycle covers local state and memory. The exact PSP size validation and worker scheduling parameters remain unverified. Network authentication, ticket retrieval, and entitlement requests require an authenticated backend. The reference report records the simulated tickets and partial request cleanup separately.

## Verification

- Both guest modes first failed at the missing statistics import. The regression now checks invalid and repeated initialization, allocation failure, bounded statistics output, simultaneous allocations in both NP libraries, and complete memory release.
- The build, 988 unit tests, and 12 local server tests passed. `net/npauth/ticketparam` and `net/inet/offline` passed on the JIT and interpreter. The dedicated guest fixture verifies the memory imports.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
