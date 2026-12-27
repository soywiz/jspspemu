# Integration verification at the kernel memory checkpoint

## Verification

- Ran the current project tests against a fixed checkout at `8c1dc1ff` with the pinned fixture submodules and Deno 2.9.9 on macOS. The Node unit bundle passed 724 of 724, and all 12 local server tests passed.
- The six integration shards exercised 805 cases. Four shards passed, and two had one mismatch each. `threads/threads/termsuspended` and `ctrl/sampling/sampling` both passed when rerun individually on the same checkout. The parallel run and targeted reruns cover all 805 cases. A single clean run of all shards was not observed.
- The initial current-main integration run passed 804 of 805 with a mismatch in `net/inet/timing`. That case passed on the fixed kernel memory checkpoint when rerun in isolation.
- Recreated the historical audio fixture builder from its full heredoc and ran it against `c0f05289`. It passed 103 of 104 cases. The `audio/sceaudio/output` fixture differed on 21 of 168 lines, reproducing the unresolved historical timing issue. The builder intentionally ignores reschedule annotations, as in the original cloud run.

## Remaining risks

Parallel execution can affect wall-clock-sensitive tests. The targeted reruns isolate the observed mismatches but do not establish which host scheduling events produced them. The historical audio result applies to the recovered checkpoint.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
