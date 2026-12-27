# Kernel UID type inheritance

## Change

- `SysMemForKernel` exposes the UID manager control block and supports creating and deleting kernel UID types. The control blocks in guest RAM include root and basic types, metatypes, inherited payload sizes, callback-table pointers, encoded UIDs and the linked type list.
- Type registration preserves the parent relation and updates the metatype's child count. Duplicate names, missing parents and deletion with descendants report distinct kernel errors. The [firmware UID implementation](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/uid.c) defines the lookup order and layout.
- This batch registers types. Allocating instances, calling their methods and resolving the other emulator object classes through firmware UID pointers require further work.

## Verification

- Both guest syscall tests failed on the missing UID manager import before the change. They pass on the JavaScript JIT and interpreter. Testing a missing parent with an existing child name initially hit the duplicate-name check first, which matches firmware. The corrected test exercises the two errors independently.
- Build, 809 Node tests, 12 server tests, four PSP memory and module fixtures on the JIT and two PSP fixtures on the interpreter passed. The pinned audit reports 715 unresolved candidate pairs.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
