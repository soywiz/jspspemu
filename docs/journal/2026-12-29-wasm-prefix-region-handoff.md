# Keep VFPU prefixes with compiled consumers at Wasm handoffs

## Problem

After folding prefixes into branch delay slots, two matching Spider-Man 3 combat traces still transferred 16,254 source-prefix writes and 16,254 vector moves. The prefix at `0x08939b18` always arrived with all prefixes clear. Its region began at `0x08939b00` and ended just before the `VMOV.Q` at `0x08939b1c` because that instruction already had a compiled entry. The region was seven instructions long.

## Change

When a Wasm region would hand off immediately after a VFPU prefix, retain the first adjoining consumer that the region scan already decoded. The retained tail can include two more prefix writes and an unconditional delay slot. Standalone entries are still available to other callers. Record all retained instruction words so modifying a consumer invalidates the region containing the folded prefix.

For resume profiles that already recorded a prefix and move in separate regions, append the adjoining recorded move before compiling. The existing publication check validates both words against restored memory. This reuses the rest of the profile and avoids widening the maximum recorded region size. [Region scanner and resume preparation](../../src/core/cpu/cpu_core.ts)

## Investigation notes

- Changing demand compilation alone left the two hot transfers on the existing resume profile. An instrumented replay confirmed that it still installed the seven-word region ending before the move.
- With separate, empty performance caches, both the control and the demand-only candidate avoided the hot pair. Eleven of 12 windows matched the reference canvas and every window completed 378 GE enqueues, so the existing profile shape explains the persistent calls in this replay.

## Verification

- The new regression first compiles the consumer on its own. The old scanner stops before the move and fails the region-span assertion. The new region runs the pair in two cycles with no prefix helper. Changing the move on the next cache line invalidates both entries.
- A second regression restores the pair from separate batches and checks that a mismatched move prevents publishing the extended region. The previous resume path published the prefix-only region regardless. The updated path preserves the independent move entry and executes the matching pair without a prefix helper.
- The production build, 1,263 unit tests and 12 serving tests passed. Seven PSP hardware fixtures covering instruction-cache invalidation, branches, prefix handling and vectors passed on Wasm and the interpreter.
- With the existing resume profile, the matching control traces made 16,267–16,268 source-prefix transfers and 16,254–16,256 move transfers. The matching candidate traces made two to three source-prefix transfers and zero to one move transfer. Eleven of 12 Chrome windows matched the reference canvas and 378 GE enqueues. The differing cold candidate ended one frame earlier. All windows recorded zero JavaScript dynarec regions.
- Matching untraced warm windows covered 126 vblanks in 2.52–2.59 s on the control and 2.53–2.56 s on the candidate. The longest interval was under 30 ms. The timing ranges overlap, and the checkpoint remains slower than real time.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
