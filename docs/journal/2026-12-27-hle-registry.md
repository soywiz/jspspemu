# Registry firmware aliases and typed writes

## Change

- Ported 16 reference NIDs for the PSP registry. Nine firmware aliases share the existing category and value readers. The other NIDs create, update and remove typed entries, remove categories, and remove closed named registries.
- Preserved the system registry's handle zero, reference count and initial entries. Registry values and named profiles live inside each emulator instance. The guest cannot remove the system registry or access a host path by passing a name. Removing a guest category or key invalidates its open handles.

## Verification

- Four guest syscall tests failed before the change and passed on both the JavaScript JIT and interpreter afterward. They cover default system values through the firmware aliases, custom registry creation, write permission, typed updates, duplicate keys, and handle invalidation.
- Build and the 746-test Node unit bundle passed. The pinned references report 843 unregistered candidates. The checked-in PSP test catalog has no standalone registry fixture.

## Remaining risks

The named registry behavior comes from the recovered implementation and is verified in the emulator. PPSSPP documents that it has only confirmed the system registry and leaves registry removal unimplemented. Registry writes here persist across guest calls and through emulator state. Binding the whole registry to real PSP storage files and verifying exact firmware error codes remain open.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
