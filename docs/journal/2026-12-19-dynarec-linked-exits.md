# Keep reachable loop tails and reuse compiled branch exits

## Investigation

The Attica fight spent about 816 ms per wall second inside the main guest thread in one profile. Generating new regions took about 14 ms within that time. A separate counter build showed about 3.5 million compiled function entries and 3 million lookups per second. The 4096-entry cache already handled about 97% of those lookups.

Several hot loops left the generated function at an unconditional branch even when an earlier conditional targeted the next instruction. Branches leaving a region looked up a fixed destination repeatedly. The outer dispatcher could then repeat the same lookup. A fallthrough from one branch directly to another also polled the clock twice at the same PC.

## Change

Follow reachable adjacent loop tails within the existing region limits. Link fixed conditional exits to the same invalidatable wrappers used by jumps. Reuse an existing link if its PC matches the dispatch address. Share the fallthrough clock check with direct call returns.

## Verification

- Both new regressions first failed. One stopped before the loop tail. The other made four extra target lookups in two runs. They now cover cycle counts, one poll on the fallthrough branch, likely slots and replacement of a linked destination.
- Build, 266 unit tests, server isolation and 17 PSP cases on JavaScript and interpreter passed.
- In the counter build with local register views, calls fell to about 2.4–2.6 million and lookups to 0.54–0.58 million per second during attacks. The separate timing run with just the links reached 99–100% while stationary after warm-up. It still slowed during active combat.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
