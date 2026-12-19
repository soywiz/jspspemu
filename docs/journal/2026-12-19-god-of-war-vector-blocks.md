# Keep vector math sequences in the CPU worker's linked blocks

## Problem

The Attica profile counted about 55,000 block exits at vfim and 26,000 at vsin per second. Each exit exchanges the scalar register files and resumes JavaScript dispatch.

## Change and investigation

Use the existing VFPU methods on the active thread for vector immediates, initialization, arithmetic, dot products, matrix products and unary operations. Precompute half-float immediates while compiling a block. Vector operations share a temporary instruction decoder and still consume prefixes and handle register aliases in CpuState.

The first subset moved most exits to vdot. Including dot products and adjacent arithmetic reduced dispatcher entries from about 194,000 to 148,000 per second in two eleven-second browser samples with the same temporary GE experiments. Main-thread guest execution went from 815 to 794 ms/s. The profiles hovered near 49 flips/s, so these changes alone do not account for the remaining frame budget. Around 50,000 exits/s now occur at vcmp, which has a timing hazard and stays on the regular dynarec.

## Verification and risks

A differential test failed first on the missing vfim and then on the missing vdot. It now matches all 128 VFPU lanes and the return address after a masked immediate, overlapping operations and a vector delay slot. An initial test encoded vhdp instead of vscl. The test was corrected and the suites rerun with the complete sequence. Build, 277 unit tests, server checks, 27 normal and interpreted PSP cases and nine Wasm cases passed. The linked path is limited to the Fast worker with coherent RAM. Interactions with other VFPU instructions still depend on the existing JS helpers.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
