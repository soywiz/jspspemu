# Verify the full interpreter suite at the LoadCore checkpoint

## Verification

- Built the isolated archive of `02587dd7` and ran all six integration shards with `--interpreted` on Deno 2.9.9 and macOS WebGPU. The two fixture submodules were pinned to `cb26062` and `52b1ebc`.
- The first run passed 807 of 808 captures. Results by shard were 240/241, 114/114, 114/114, 113/113, 113/113, and 113/113. All paired network captures and the VFPU cases passed.
- `threads/scheduling/scheduling` differed from line 15 on thread result markers and vblank ordering. An isolated retry on the same archive passed. The same capture has differed intermittently in the JIT run at `bb0a7c84`. This leaves a timing regression risk for the scheduling capture under suite load. [Earlier JIT results](2026-12-28-hle-me-wrapper-full-integration.md)
- The archive covers HLE development through the LoadCore export lists. It predates the later targeted checkpoints.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
