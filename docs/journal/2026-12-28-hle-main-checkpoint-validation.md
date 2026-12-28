# Verify the integrated HLE checkpoint and reconcile the remaining inventory

## Runtime verification

- The six full JIT integration shards at `ee62061c` passed 807 of 808 on the first run. Results were 241/241, 113/114, 114/114, 113/113, 113/113, and 113/113. The second mono ATRAC decode in `threads/scheduling/callcosts` took about 700 microseconds. The lower-priority thread received 50–90% of the interval, versus the captured expectation of more than 90%. The same case passed on an isolated rerun from the same archive. Earlier published checkpoints exhibited the same scheduling variation.
- At `9adef34c`, the build, 1042 unit tests, and 12 server tests passed. Thirteen selected PSP captures passed with each CPU engine. They covered thread return and events, asynchronous I/O, FAT controls, registered drivers, kernel utility calls, savedata versions, module loading, MPEG ring buffers and playback, JPEG decoding, and WebGPU drawing. The optional `utility/savedata/secureversion` capture passed in about 124 seconds per engine.
- The concurrent Wasm optimization at `6e2a3511` passed the build, 1043 unit tests, and 12 server tests. The HLE candidate inventory and pending report remained byte-identical across this update. The earlier full interpreter run passed all 808 cases at `70a8445d`, as recorded in the savedata verification journal.

## Inventory verification

- The current comparison against PPSSPP `29f0a23` and Jpcsp `00ac4d6` contains 2,334 reference candidates. Relative to integration baseline `d58de77c`, 568 candidate pairs gained a registration and every prior candidate registration is still present. Registration records include valid aliases and are distinct from behavioral verification.
- The reviewed report has 433 pending pairs, of which 409 are unregistered and 24 have registrations with incomplete behavior. The registered gaps include 14 placeholders and ten partial implementations. All entries have review evidence. Runtime lookup found all 99 alternate namespace matches. The other unregistered candidates include incomplete reference handlers and operations that depend on unavailable device, service, or authenticated firmware behavior.
- The recovered Git bundle contains `c0f05289` and requires `514634c4`. The backed-up patch matched a fresh binary diff of that checkpoint byte-for-byte. The historical comparison reproduced all 658 added pairs. In the current registry, 636 of those pairs resolve and 22 remain intentionally unresolved, with reasons in the original recovery journal.
- Run `npm run -s hle:compare -- <ppsspp-dir> <jpcsp-dir> --pending --json` to reproduce the reviewed list. `--missing --review` lists the unregistered candidates alone.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
