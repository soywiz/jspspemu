# Recovery of the cloud HLE checkpoint

## Problem

The cloud executor stopped starting before its changes could be handed off. The local export held 572 history entries for a checkout based on `514634c4`.

## Change

- Replayed 131 file-change records (192 path operations), 26 source heredocs, and five reviewed source mutations in chronological order in a separate checkout. The replay produced `a9b3ea37` across 83 files. The historical commands were inspected for writes, and their shell wrappers, builds, and Linux paths were excluded from replay.
- The exported `sceParseUri.ts` heredoc contained a masked expression in the password split. The first build failed there. Restoring the existing separator comparison, which is also present in the current parser, produced checkpoint `c0f05289`. The Git bundle and `jspspemu-hle-cloud-verified.patch` preserve that checkpoint against `514634c4`. The original `jspspemu-hle-cloud-recovery.patch` preserves the replay before the parser correction. The historical libc file contains an extra blank line at EOF.
- Used reference sources pinned to PPSSPP `29f0a23` and Jpcsp `00ac4d6daedd89c0492093ae83fb0d3d819af414`. The recovered cloud parser reproduced 1,871 missing pairs at the old baseline and 1,213 at the checkpoint, a difference of 658 pairs. The current runtime audit resolves 423 of those 658 pairs on `4e50fd94`, leaving 235 historical additions to review for integration.
- Current main's audit counts 2,334 upstream candidates, including 1,316 with a local registration and 1,018 without one. It also recognizes upstream aliases that the historical parser missed. The audit measures registration. Per-call verification is tracked in the integration entries.

## Verification

- Historical build passed. The recovered JIT suite passed 141 of 141, and the interpreter passed 137 of 141. The four interpreter mismatches were `colors`, `gum`, `matrix`, and `vavg`, the same cases reported for the old checkout.
- The current worktree uses local copies of the pinned autotest submodules. Submodule initialization could not write the shared Git metadata from the sandbox. The ordinary checkout was used as a read-only source for those fixtures.
- Reproduce the current inventory with `npm run -s hle:compare -- <ppsspp-dir> <jpcsp-dir> --all --json` and the unregistered candidate list with `--missing --json`.
- The legacy export registration counts include aliases and are insufficient to establish the accuracy of timing, error handling, or guest-memory layouts. The cloud audio timing discrepancy still needs review with the current audio scheduler.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
