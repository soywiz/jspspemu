# Kernel interrupt and syscall lookup exports

## Change

- Kernel interrupt imports register, enable, disable and release subhandlers, including on the emulated GPIO interrupt. The user registration checks still apply to user imports. Explicit kernel dispatch passes the supplied first and third arguments and the registered second argument, then returns the guest handler's result.
- The kernel CPU interrupt enable export uses the existing resume path. `sceKernelGetSyscallRA` returns the return address at entry to the HLE syscall, and `sceKernelQuerySystemCall` validates and decodes the executable import stub the loader uses for HLE calls.
- The [uOFW export table](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/exports.exp) identifies the kernel library and confirms `A0F88036` and `F153B371` for firmware 6.60. The PSP NID catalog suggested different associations for `AF799F96` and `E526B767`. The uOFW implementations assign those entries other operations, so callers cannot resolve them as aliases here.
- A direct guest handler call uses the emulator's current callback stack. The firmware's separate user interrupt stack and monitoring callbacks are outside this batch.

## Verification

- Four guest syscall regressions failed on missing imports and passed on both CPU backends. Writing the test stubs with the loader's memory view exposed the distinction between cached data reads and instruction fetch. The lookup now reads the executable bytes and accepts aliases of the same stub.
- Build, 803 Node unit tests, 12 server tests, four PSP interrupt fixtures on the JIT and two PSP interrupt fixtures on the interpreter passed.
- The pinned audit still reports 741 unresolved candidates. Jpcsp attributes the new matching kernel imports to the `InterruptManager` Java class, and the original source inventory does not include them under the firmware library.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
