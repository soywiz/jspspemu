# Verify the HLE codec and power checkpoints

## Runtime verification

- The full JIT integration suite at `e7c21319` passed 807 of 808 on the first run across all six shards. The second mono ATRAC decode in `threads/scheduling/callcosts` took about 700 microseconds. The lower-priority thread received 50–90% of the interval, versus the captured expectation of more than 90%. The same case passed on an isolated rerun of the exact bundle. This matches the scheduling difference recorded in the earlier full run.
- The full interpreter integration suite at `bfae6a01` passed 808 of 808 on the first run. The shard results were 241/241, 114/114, 114/114, 113/113, 113/113, and 113/113.
- At `ae658680`, build, 1056 unit tests, and 12 server tests passed. The two CPU engines each passed `power/power`, `power/volatile/lock`, `threads/threads/suspend`, and `display/vblankphase`. The exact lock counts and kernel-handler order use guest fixtures.

## Inventory verification

- The comparison against PPSSPP `29f0a23` and Jpcsp `00ac4d6` has 2,334 reference candidates. Relative to `d58de77c`, 573 gained a registration and every prior candidate registration is still present.
- The reviewed report has 432 pending pairs. It includes 404 unregistered candidates, 11 local placeholders, and 17 partial local implementations. The namespace comparison confirmed 100 alternate-library matches among the unregistered reference pairs. The power locks and the MPEG matrix remain partial because the corresponding machine transitions and alternate matrix controls still need evidence.
- Run `npm run -s hle:compare -- <ppsspp-dir> <jpcsp-dir> --pending --json` to reproduce the reviewed list. The `--missing --review` options report unregistered candidates.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
