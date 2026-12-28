# Persist PSP registry flushes

## Change

`sceRegFlushCategory` commits the selected category subtree. `sceRegFlushRegistry` commits the entire open profile. Both wait for storage completion. A failed initial read cannot replace the stored profile with defaults. The firmware 6.60 driver exports use the same registry handles and storage, and removing a closed user registry deletes its stored profile. [PSPSDK registry API](https://pspdev.github.io/pspsdk/group__Reg.html) · [uOFW registry exports](https://github.com/uofw/uofw/blob/master/src/kd/registry/exports.exp)

The browser uses a separate IndexedDB database per emulator storage key. A category update reads and updates its profile in one transaction. Game startup loads the persisted registry before guest execution. The in-memory backend used by headless Node retains flushed data across launches on the same emulator instance. It has no process-level persistence.

## Verification

- The original guest fixture failed on both engines because the category stub returned success for an invalid handle. An early version of the new fixture observed the native host promise before the emulated thread resumed. Waiting for the guest completion callback established the syscall result and allowed the persistence checks to run.
- Both guest engines verify category scope, complete profile flush, storage errors, and deletion. Chromium ran the same guest fixtures with a fresh emulator instance for each launch and reopened the IndexedDB records. The failed-write and failed-read cases preserved the committed profile.
- Build, 1071 unit tests, and 12 server tests passed after rebasing onto `03020e24`. `misc/reg`, `misc/sdkver`, `modules/loadexec/loader`, and `threads/callbacks/callbacks` passed on the JIT, interpreter, and Wasm. The hardware capture verifies registry reads and handles. The write and storage-error tests use a synthetic guest profile.
- The full JIT integration suite passed 808/808 across all six shards. This run used the registry working tree before the final checks for unopened system handles and before the independent Wasm update. The published checkpoint passed the focused captures and guest fixtures with those checks in place.
- Compared with PPSSPP `29f0a23` and Jpcsp `00ac4d6`, the reviewed inventory has 432 pending pairs. It includes 399 unregistered candidates, 10 local placeholders, and 23 partial local implementations. The two driver exports are present in the firmware export list. Neither is counted as a new candidate registration in the pinned inventories.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
