# Indexed system clocks and I/O controls

## Change

- Implemented the five `sceSysreg_driver` clock and I/O operations identified by PPSSPP's lowio analysis, including their firmware aliases. They update individual bits in the shared register bank and return the previous bit. Indexed operations accept 0 and 1, and the `0x60` register setter accepts boolean values only.
- The adjacent audio-related `C36775AD` family still lacks a verified operation. PPSSPP logs its current handler as unimplemented.

## Verification

- Both guest engines originally failed at the missing `8B1DD83A` import. The regression passes for all 25 NIDs, verifies that each index addresses a distinct bit, checks error codes, and checks register contents after repeated and invalid requests.
- Build, 875 unit tests, and 12 local server tests passed. Four Media Engine and MPEG fixtures passed on the JIT, and two Media Engine fixtures passed on the interpreter. The pinned inventory fell from 582 to 557 unresolved candidates. Physical peripheral timing for these register controls remains unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
