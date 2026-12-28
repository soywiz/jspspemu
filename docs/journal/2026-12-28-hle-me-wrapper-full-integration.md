# Full integration at the Media Engine wrapper checkpoint

## Verification

- Ran all six JIT shards from an isolated archive of published commit `bb0a7c84`, using Deno 2.9.9, WebGPU, the locked Node dependencies, and both PSP fixture submodules. The first run passed 806 of 808 cases. Results by shard were 240/241, 113/114, 114/114, 113/113, 113/113, and 113/113.
- `threads/scheduling/scheduling` produced different vblank and thread markers in the full run. Focused runs passed on the same commit and on `6d2a3631`.
- `threads/scheduling/callcosts` reported a roughly 700 µs second mono ATRAC decode in the first run and the focused retry. The lower-priority thread received 50–90% of the interval, while the PSP capture expects more than 90%. The same timing difference has been observed intermittently on `4f66d20f`, before the Media Engine wrapper changes.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
