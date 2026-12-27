# Compare Wasm block limits in Shattered Memories

## Question

The JavaScript compiler decodes up to 128 instructions into a region with local branches. The worker emits linkable Wasm blocks from those decoded instructions, with a nominal cutoff of 64. Its dispatcher can chain these blocks with a budget of up to 2,048 guest cycles, clamped to the next PSP timer deadline. Each block needs enough remaining budget for the complete block.

## Measurement

Chrome replayed the same snowy street from slot 1 at 1920 × 1088 with xBRZ and the default worker settings. An intercepted worker response changed only the emitter cutoff for the 128 variant. Two fresh loads per cutoff each restored the save and walked the same route twice. Both cutoffs measured 48–50 FPS and 81–83% guest speed. The second passes ran near 49.5–49.8 FPS with either cutoff.

The first attempt read block sizes after linking, when the cache keeps only ownership metadata. A second pair of runs counted lengths as the compiler emitted blocks. The 64 cutoff made 128 of about 37,000 emitted blocks at least 64 instructions long. The 128 cutoff made 107 of about 37,000 longer than 66 instructions. The counts measure emitted blocks, so they cannot establish how often those blocks executed.

## Result

The production cutoff stays at 64. Raising it did not improve this route. A different game with hot straight-line regions could benefit, and larger blocks could be rejected more often when a PSP timer is close.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
