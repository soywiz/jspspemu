# Verify the full JIT suite at the KUBridge checkpoint

## Verification

- Built the isolated archive of `136ce8f3` and ran all six integration shards on Deno 2.9.9 and macOS WebGPU with the pinned fixture submodules `cb26062` and `52b1ebc`. The first run passed 807 of 808 checks. The shard results were 241/241, 113/114, 114/114, 113/113, 113/113, and 113/113.
- `threads/scheduling/callcosts` differed at the second mono ATRAC decode. Both outputs reported a successful decode in the `~700us` bucket. The lower-priority thread's work was reported in the `50-90%` bucket instead of `over 90%`. A focused retry on the exact build reproduced the same mismatch. Earlier checkpoints showed the same mismatch intermittently. The full interpreter run on `4380eee9` passed that capture and all 808 checks.
- The archive contains KUBridge and the Media Engine audio imports. Later stdio, Syscon, MPEG, and SystemCtrl changes have their own targeted verification.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
