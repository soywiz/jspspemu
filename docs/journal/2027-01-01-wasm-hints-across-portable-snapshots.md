# Reuse Wasm hints across portable snapshots of the same executable

## Problem

Restored the original Graveyard slot from an isolated Chrome test profile. The state predates portable Wasm hints. A fresh worker took 220 ms between the first two guest vblanks. In a separate trace, the interval took 227 ms and ran 357,749 guest instructions in the interpreter while the compiler worker processed 89 requests. The CPU recorded one synchronous GE command lasting 5.6 ms during that interval. These timings overlap.

## Change

For an explicit portable restore lacking its own hints, read the newest available profile for the same executable from the existing local snapshot index. Use up to 96 of its batches and keep checking their guest words against restored RAM before installing the compiled code. Exact local profiles and embedded hints retain priority. The snapshot file and compiler artifact formats are unchanged.

An initial browser trial missed the profile when its IndexedDB lookup took longer than the 12 ms window. Start the lookup while reopening resources and limit the extra wait afterward. A second trial improved the first load but left a 201 ms interval on the first reopen. Demand capture omitted blocks that the borrowed profile had already installed. Keep the borrowed batches with the new demand batches within the existing profile limits so they are available for the next restore.

## Verification

Used the European MediEvil Resurrection release in Chrome with separate CPU, Wasm compiler and GE workers, WebGPU at 4× and native texture resolution. First played Dan's Crypt long enough to learn its snapshot profile. Each Graveyard restore then started in a fresh emulator worker, with the same input sequence over 480 guest vblanks. All paired runs presented 478 frames and reported zero JavaScript recompilations and zero Wasm failures.

| Graveyard restore | 62f19613 | Change |
| --- | ---: | ---: |
| First import, longest vblank interval | 213 ms | 132–133 ms |
| First import, presentation rate | 58.07 FPS | 58.87–58.94 FPS |
| Reopens, longest vblank interval | 87–89 ms | 91–96 ms |
| Reopens, presentation rate | 59.26–59.30 FPS | 59.26–59.31 FPS |

An 880 × 440 center crop of the first reopen matched the control pixel for pixel. The next reopen had a normalized RMSE of 0.0054 against its control. The new first import still showed an additional 56–58 ms interval later in the sequence. A fresh browser with an empty profile cache and other Graveyard encounters remain outside the verified improvement.

The production build, all 1,831 unit tests and all 15 server checks passed. The new tests cover executable matching, exact-profile precedence, stale index entries and retaining the borrowed batches when learning the target snapshot.

## Execution metadata

- Date 2027-01-01
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
