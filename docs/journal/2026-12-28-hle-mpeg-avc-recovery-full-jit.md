# Verify the full JIT suite at the AVC recovery checkpoint

## Verification

- Built an isolated archive of `ab968c3b` and ran all six integration shards on Deno 2.9.9 with macOS WebGPU. The two fixture submodules were pinned to `cb26062` and `52b1ebc`. The initial shell loop used a reserved variable name and exited before running a shard. The built archive was reused with a corrected loop.
- The first run passed 807 of 808 captures. Results by shard were 241/241, 113/114, 114/114, 113/113, 113/113, and 113/113. All MPEG and paired network captures passed.
- `threads/scheduling/callcosts` differed at the second mono ATRAC decode. Both the expected and actual output reported roughly 700 µs and a successful decode. The low-priority thread's measured share fell in 50–90% instead of above 90%. The focused retry on the exact archive passed. This remains an intermittent timing difference. [Earlier JIT results](2026-12-28-hle-kubridge-full-jit.md)
- The archive includes the AVC recovery import and predates the subsequent ARK, Sysreg, and savedata checkpoints.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
