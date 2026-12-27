# Full integration verification of the published HLE merge

Ran the pinned fixture catalog against the source tree of published commit `28dfa0d9` in an isolated temporary directory on macOS with Deno 2.9.9 and WebGPU. The six integration shards passed 239, 114, 114, 113, 113 and 113 cases respectively. All 806 cases passed without retries. The first shard includes standalone integration regressions as well as paired PSP cases.

The temporary checkout used the isolated worktree's locked dependencies after the offline npm cache lacked `playwright-core`. The lockfiles were identical. Later checkpoints have their own focused regression results documented in their journals.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
