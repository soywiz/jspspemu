# Verify the video codec memory checkpoint across the PSP catalog

## Verification

- Archived `1d0449f3` and compiled the integration runner from that revision. Used the pinned fixture submodules `cb26062` and `52b1ebc`, Deno 2.9.9, and the local WebGPU adapter.
- The first JIT run passed 807 of 808 tests across six shards. Shard counts were 241/241, 114/114, 113/114, 113/113, 113/113, and 113/113.
- `threads/scheduling/costs` was the only failure. The first 1 microsecond delay produced the PSP test's approximate 100 microsecond bucket instead of 50–100 microseconds. The isolated rerun from the same archive passed. The first-run difference remains recorded as a scheduling variance.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
