# Full PSP integration run for the kernel boot checkpoint

The six integration shards passed 239, 114, 114, 113, 113 and 113 tests from the source of published commit `4f66d20f`. All 806 cases passed without retries. The first shard includes standalone integration regressions as well as paired PSP cases.

The run used macOS, Deno 2.9.9 and WebGPU in an isolated source archive with the checked-in PSP fixtures and matching dependency lockfile. The shards ran in sequence while later HLE checkpoints received their own focused tests.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
