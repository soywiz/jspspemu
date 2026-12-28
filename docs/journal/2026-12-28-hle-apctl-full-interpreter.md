# Verify the full interpreter suite at the APCTL checkpoint

## Verification

- Built the isolated archive of `4380eee9` and ran all six integration shards with `--interpreted` on Deno 2.9.9 and macOS WebGPU. The fixture submodules were pinned to `cb26062` and `52b1ebc`.
- All 808 checks passed on the first run. The shard totals were 241, 114, 114, 113, 113, and 113. This includes the VFPU cases that failed in the historical recovery base, the scheduler captures that intermittently differed in JIT, and the paired ad hoc captures.
- The archive contains the network callback and APCTL work through `4380eee9`. Later HLE checkpoints have their own targeted verification. This run does not cover their source changes.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
