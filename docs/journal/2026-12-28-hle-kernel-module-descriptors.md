# Kernel module lookup descriptors

## Change

- The six kernel lookups by UID, name and address return a stable `SceModule` pointer in PSP kernel RAM. The prior `CCE4A157` handler always returned null. A name match selects the newest loaded module, and address queries use the loaded ELF segments.
- The descriptor follows the [PSP 6.60 layout](https://github.com/uofw/uofw/blob/master/include/loadcore.h), including segment alignment, which follows segment sizes before the thread parameters. The emulator writes the tracked module identity, attributes, entry points, memory ranges and state. Secondary IDs start at `0x10001` and follow registration order. A descriptor's address and linked-list membership survive save and restore and are released on unload.
- The kernel allocates the list when first queried to preserve the existing load and allocation behavior for guests that do not use it. Load-time register values and checksums remain unpopulated because they are outside the current loader model. The image block ID remains zero when the loader's partition has no exposed memory-block UID.

## Verification

- Four guest syscall cases failed on missing imports or the null placeholder before the change. They pass on the JavaScript JIT and interpreter and cover the segment bounds, both UID types, duplicate names, start and stop transitions, stable addresses and memory reclamation. The save-state round trip checks both linked and unlinked module states.
- Build, 805 Node tests, 12 server tests, four PSP module fixtures on the JIT and two PSP module fixtures on the interpreter passed.
- The pinned audit reports 736 unresolved candidate pairs. Five imports are newly resolved and the previously registered UID placeholder now returns real module metadata.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
