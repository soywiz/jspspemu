# Share dynarec clock checks across compiled regions

## Problem

Each label and branch repeated the guest clock update, host deadline test and three coprocessor hazard checks in the generated JavaScript. Longer functions paid for these copies during generation and host compilation.

## Change

Pass the current clock, elapsed instruction count and host timing mode to a small shared helper. Only enter the full boundary handler on a deadline or an outstanding hazard. All three hazard PCs use -1 for inactive, so a single bitwise AND can check for any active PC. Keep the existing check sites, including zero-cycle entries, and charge branches together with their delay slots.

## Verification

- An experimental second deadline expressed in guest clock units reached only 72–79% during the busy windows and complicated changes to the CPU frequency. It was discarded.
- The new regression first failed because compiled runs bypassed the guest clock method. It verifies an entry poll, a straight-line advance, the branch pair at 333 MHz, and expiry of a floating-point hazard without host timing.
- Build, 262 unit tests, server isolation and ten PSP cases in both the dynarec and interpreter passed.
- At 2× with unchanged scalar precision the first two busy intervals in the Attica encounter improved from 74–79% to 88.7–89.7% of real time, around 20 new frames per second. Cold restores and host load still affect throughput.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
