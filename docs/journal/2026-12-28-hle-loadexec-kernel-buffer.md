# Kernel LoadExec from a guest buffer

## Change

- Implemented `sceKernelLoadExecBufferVSHUsbWlan` (0xBEF585EC). The export validates the guest buffer and arguments, copies them before the RAM reset, and starts the program through the existing executable loader without creating a Memory Stick file.
- File and memory launches share format detection, graphics handoff, and runtime replacement. A memory launch keeps the caller's working directories and uses the existing virtual executable name. The memory import receives an already-populated PSP buffer.

## Verification

- The JIT and interpreter initially failed at the missing import. Both now execute the pinned `simple.prx` PSP fixture directly from guest RAM and check its actual output, argument bytes, and retained host directory. They also verify that a missing pointer or unrecognized file format leaves the current runtime available.
- Build, 857 Node tests, and 12 local server tests passed. `modules/loadexec/loader` and `threads/callbacks/exit` both passed on the JIT and on the interpreter. Direct hardware results for the buffer import were unavailable in the pinned fixtures. The pinned audit reports 633 unresolved candidates.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
