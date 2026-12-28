# Share the MediaMan drive event with ThreadMan

## Problem

The firmware exposes a ThreadMan event flag named `SceMediaManUser` and uses it for UMD waits and cancellation. The emulator had an independent wait queue, and kernel callers could neither obtain the event flag nor set and clear the drive bits it carries. Jpcsp leaves the kernel mutations without a working event update. [Firmware MediaMan waits and flag operations](https://github.com/uofw/uofw/blob/master/src/kd/mediaman/mediaman.c)

## Change

The drive now exposes a real ThreadMan event flag with the firmware's event name, attributes and initial pattern. User and kernel MediaMan waits refer to that flag. Kernel setters and clearers update the drive status and the event pattern. ThreadMan can also wait on or manipulate the event directly. MediaMan cancellation resets the event pattern to the current drive state and wakes both sets of callers. A restored older save can still complete waits held by the previous UMD queue. The original and 6.60 kernel NIDs share these paths. [Kernel UMD NIDs](https://pspdev.github.io/psplibdoc/modules/mediaman.prx_sceUmd.html)

## Verification

- The guest test initially failed because the 6.60 event ID export was missing. Both JavaScript JIT and interpreter now verify the event metadata, old and new status aliases, independent drive and ThreadMan pattern reads, cross-library wakeups, shared cancellation, and a timed expiry.
- A MIPS ELF used the normal headless entry point. A guest alarm called the MediaMan setter to wake a ThreadMan wait. A second alarm used the direct ThreadMan setter to wake a MediaMan wait. The result matched in JavaScript JIT, interpreter and Wasm.
- The production build, 1,166 unit tests and 12 serving tests passed. Six captured UMD cases and four ThreadMan event cases passed in each of JavaScript JIT, interpreter and Wasm.
- The pinned-reference audit records 368 unregistered pairs, 10 local placeholders, and 35 partial implementations after the UMD error query moved to verified behavior.
- The six full JIT shards at `26e91a74` passed 810 of 811 cases. `threads/scheduling/callcosts` measured 50–90% of the second mono ATRAC decode interval for the lower-priority thread instead of more than 90%. The first isolated retry reproduced the same difference. The decode itself succeeded after roughly 700 µs in both outputs. [Earlier reproduction on both sides of the standby change](2026-12-28-hle-power-standby.md)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
