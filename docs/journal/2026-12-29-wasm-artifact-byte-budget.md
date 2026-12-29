# Retain compiled Wasm artifacts by byte budget

## Problem

Driver 76's test browser had 512 compilation batches using 14.4 MB of payload. At that count the cache evicted useful artifacts even though its per-batch and entry limits allowed up to 64 MiB in total. Restoring a checkpoint after another game populated the cache could require emitting all its regions again.

## Change

Keep up to 64 MiB of artifact payloads and 4,096 batches. Evict the oldest writes when either ceiling is reached. The age and size index provides sizes during eviction without copying the compiled bytes. The browser upgrades the existing artifact database in place and records total usage in the same transaction as inserts, replacements and evictions. This lets two compiler workers write without racing the totals. Each worker loads keys only for its own compiler version. The save state format and the checks on the guest instructions and entry addresses continue to apply.

## Verification

Seeded two separate Chrome profiles by restoring the same Driver 76 checkpoint at 4× on Apple WebGPU. Then stored 600 batches of about 30 KB each with different keys before restoring again. The fixed-count cache went from 241 to 512 batches after the new writes and hit zero of the 192 requested resume batches. The byte-budget cache went from 237 to 837 batches and hit all 192. Both linked 242 modules, presented 120 frames in the measured window, and compiled zero JavaScript regions. The cumulative duration of the optional worker requests fell from 24.63 s with misses to 3.92 s with hits. Those requests overlap. Both measured windows were about 2 s and the longest intervals during lead-in varied, so the replay establishes retention and less repeated compilation work.

The browser regression seeds a version-1 cache and verifies that two concurrent writers can add small batches beyond the old 512-entry ceiling. It also checks replacement accounting and eviction at 64 MiB with full-size batches. The old implementation failed by evicting an existing entry below budget. The browser test passed after the change. The web build, 1,427 unit tests, 14 serving checks, and three focused Wasm integration cases passed.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
