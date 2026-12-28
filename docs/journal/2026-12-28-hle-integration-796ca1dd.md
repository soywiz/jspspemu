# Integration verification through the game data install checkpoint

The six integration shards ran with Deno 2.9.9 and WebGPU against an isolated source archive of published commit `796ca1dd`, using locked fixture submodules and dependencies. Shard counts were 240/240, 113/114, 114/114, 113/113, 113/113, and 113/113.

`threads/scheduling/callcosts` intermittently gives the lower-priority thread 50–90% of the second mono ATRAC decode interval. The PSP fixture expects over 90%. The measured duration still falls in the same roughly 700 µs bucket. The selected case passed once and failed once when run separately at `796ca1dd`. Three serial runs on the earlier published `4f66d20f`, which passed all of its integration shards during its initial run, reproduced the same mismatch twice and passed once. The result remains intermittent across both published checkpoints.

The earlier `7039e4a4` run also flagged a triangle strip test that passed the shader generator as text. The upstream `7e19e45b` correction restored that check, and the exact `796ca1dd` archive passed the entire first shard. The separately rerun `threads/scheduling/scheduling` fixture passed.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
