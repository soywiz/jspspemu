# Keep unaligned reads and bit fields in shared CPU blocks

## Prompts

> sigue optimizando el GTA hasta que vaya a 30fps estables holgadamente

## Problem

The Fort Baxter motorcycle route in Vice City Stories ran at 26.77–27.66 FPS after warmup. A separate instrumented run counted over 300,000 exits from Wasm per second. Frequent exits included INS and paired LWR/LWL reads.

## Change

The worker compiler now merges individual aligned words in registers, keeping the checked memory path for aliases and VRAM. It compiles INS and EXT with constant masks. Full-width masks previously wrapped to zero in the JavaScript helper. Checked bit field behavior against PPSSPP IRCompALU and the load merges against Jpcsp LsuState.

## Verification

Both regressions failed first. The build, 287 unit tests and 27 focused PSP cases passed in both normal and interpreted runs. Tests cover each byte offset, alias reads, a return delay slot and a 32-bit field.

The second slot 3 ride at 2× averaged 26.92 FPS. This is within the baseline spread. These exits alone did not explain the missed frames. The remaining risks are compile cost and timing variation when streaming new areas.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
