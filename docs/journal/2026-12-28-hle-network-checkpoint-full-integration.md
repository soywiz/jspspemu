# Full integration at the network configuration checkpoint

All six integration shards passed on the first run against an isolated archive of published commit `7478e4ae`. The shard totals were 240, 114, 114, 113, 113, and 113, for 807 passed cases. The run used Deno 2.9.9, WebGPU, the locked Node dependencies, and both test fixture submodules.

The paired networking fixtures, the triangle strip shader regression, and `threads/scheduling/callcosts` all passed in this run. The separate timing investigation still records the intermittent mono ATRAC result on earlier checkpoints. The later AAC streaming and MP4 batches have their own targeted checks.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
