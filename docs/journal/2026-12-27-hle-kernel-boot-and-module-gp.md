# Kernel boot information and module global pointer

## Change

- `InitForKernel` exposes the PSP game key configuration and the boot device of the executable loaded by the current runtime. The device comes from the resolved guest executable path, including any path set by the disc loader. The current emulator launches PSP game executables and does not provide the other firmware key configurations.
- `LoadCoreForKernel` returns the global pointer from the loaded module covering the queried address. It uses the actual loadable segment ranges, supports address aliases and returns zero outside a loaded segment, as in Jpcsp. The existing user ABI still writes the result through its output pointer.

## Verification

- Four guest syscall regressions failed on the missing exports and passed on both CPU backends. They boot the bundled disc and an ELF through the ordinary loader and query the global pointer of a loaded ELF at both ends of a segment and after unload.
- Build, 798 Node tests, 12 server tests, four PSP module fixtures on the JIT and two module fixtures on the interpreter passed. The first run used two absent fixture names. The rerun selected `modules/queryinfo/queryinfo` and `modules/idlist/idlist` from the checked-in catalog.
- The pinned audit reports 741 unresolved reference candidates. Boot chunks and the PSP Go boot query still lack verified semantics in the pinned references.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
