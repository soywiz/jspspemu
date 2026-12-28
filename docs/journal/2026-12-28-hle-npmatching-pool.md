# Reserve the NP Matching2 memory pool in guest RAM

## Changes

- `sceNpMatching2Init`, `sceNpMatching2GetMemoryStat`, and `sceNpMatching2Term` allocate, report, and release a guest memory pool. The statistics use the three-word layout and 32-byte pool overhead from PPSSPP. Free capacity comes from the allocation and the idle usage peak is zero. PPSSPP fills the peak with a dummy value. Jpcsp marks all three calls unimplemented. [PPSSPP Matching2 implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp2.cpp) · [Jpcsp Matching2 implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpMatching2.java)
- The exported lifecycle covers the local memory pool. Worker scheduling parameters, matching requests, and remote service behavior remain unverified and lack a backend. The exact PSP validation order for pool initialization and termination was unavailable.

## Verification

- The two guest regressions first failed on the missing termination import. They now verify guest RAM accounting, repeat initialization, invalid sizes and pointers, allocation failure, bounded statistics output, termination and reinitialization through the actual imports.
- The build, 960 unit tests, and 12 local server tests passed. `net/npauth/ticketparam`, `net/inet/stats`, and `net/primary/ether` passed on the JIT and interpreter. Those PSP captures verify adjacent libraries. The dedicated guest fixture verifies the three Matching2 imports.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
