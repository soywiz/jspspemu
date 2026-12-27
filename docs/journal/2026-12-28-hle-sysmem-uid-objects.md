# Kernel UID object lifecycle and inherited methods

## Change

- Custom UID objects now occupy real PSP kernel memory, with encoded UIDs, names, attributes and inherited data storage. Their control blocks link in both directions. The typed lookup verifies the exact type and deleted UIDs stop resolving.
- The new imports initialize objects through guest callbacks, dispatch an inherited method with the PSP handler arguments, and unlink and release the allocation during base deletion. An overriding guest destructor can call its inherited destructor through `sceKernelCallUIDObjCommonFunction`. Object and type names can be updated through the firmware rename entry.
- These control blocks cover types managed by the new UID service. Existing emulator subsystems such as threads and memory partitions still use their own object registries and have no corresponding control block here.

## Verification

- Both guest syscall tests failed on the missing object creation import and now pass on the JavaScript JIT and interpreter. They verify inherited initialization, method arguments, control block lookup, rename, rejection of a mismatched type, a nested destructor and cleanup of an object's neighbors.
- A persistent save-state round trip restores a custom UID and its data at the same address, then deletes it using the restored links. Build, 813 Node tests, 12 server tests, four PSP fixtures on the JIT and two PSP fixtures on the interpreter passed. The pinned audit reports 701 unresolved candidates, down fourteen from the type checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
