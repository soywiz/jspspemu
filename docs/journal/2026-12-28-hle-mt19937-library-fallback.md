# Provide a fallback for the game-shipped MT19937 library

## Problem

Some games carry an MT19937 PRX with two imports in the `sceMt19937` library. The normal loader previously depended on a guest PRX for both NIDs. Registering ordinary HLE handlers would give them priority over the game's own code. PPSSPP uses the firmware generator's state and seeding for its fallback. Jpcsp uses the older multiplier-based seeding routine for the game library. [PPSSPP library](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceMt19937.cpp) · [PPSSPP generator](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Common/Data/Random/Rng.h) · [Jpcsp library](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMt19937.java)

## Change

The two `sceMt19937` exports share the existing MT19937 implementation with `UtilsForUser`. They validate the complete guest context, seed or advance the caller's state, and return the library's invalid-pointer result. The loader records these HLE calls as fallbacks. Loading the matching guest exports patches the import stubs to jump to guest code. Unloading the PRX restores the HLE calls.

The firmware generator's state layout is backed by the PSP capture in `hash/mt19937ctx`. The two game-library NIDs remain partial in the audit because the references disagree on initialization and there is no corresponding capture of the game PRX.

## Verification

- The new loader regression first returned `ERROR_KERNEL_LIBRARY_IS_NOT_LINKED` on all three backends. It now verifies the fallback, load order in both directions, guest execution, unload, and continuation of the same generator context. The first JIT test used the single-region interop entry, which did not execute the next region after the jump into the provider. Running the guest through the normal CPU dispatcher exercised that jump.
- A MIPS ELF opened a separate synthetic provider using the guest module manager, called both guest exports through its original stubs, unloaded the provider and checked the resumed HLE sequence against the pinned PPSSPP generator through two state wraps. The normal headless loader passed on JavaScript JIT, interpreter and Wasm.
- Portable states taken before and after the provider loaded restored both the import target and the guest generator state on all three backends. A portable state created with the loader and HLE catalog from `907763c6` still dispatched to its loaded guest provider on each backend.
- The production build, 1,181 unit tests and 12 serving tests passed. Four PSP captures covering MT19937 context layout, digest operations and module linking matched on each backend.
- The published build at `7e35b7f4` incorporated the concurrent GE line-strip fix. The build, unit and serving suites, headless ELF and portable-state probes passed again. The same four PSP captures and `gpu/primitives/lines` passed on each backend.
- The six full JIT shards on the initial checkpoint passed 811 of 812 tests. `threads/scheduling/callcosts` reproduced the earlier lower-priority CPU share mismatch during the second mono ATRAC decode. Three isolated runs each on the published build and its parent `d61ca155` gave the same mismatch. [Earlier timing investigation](2026-12-28-hle-dcache-probe.md)
- The audit records 361 unregistered pairs, eight local placeholders and 45 partial implementations. Both game-library exports moved into the partial count, leaving 414 total pending pairs.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
