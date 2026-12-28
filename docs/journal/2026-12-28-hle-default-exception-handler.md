# Dispatch PSP breakpoints to registered default exception handlers

## Problem

The older default ExceptionMan registration import returned success without installing a handler. The 6.60 registration, query and release imports were absent. A guest `BREAK` could end a CPU slice, so the debugger could never see the faulting instruction or resume through its own handler.

## Change

Register and unlink kernel handler records and expose the active entry. The first word of each record links to the previous handler and execution begins eight bytes into the record. A breakpoint publishes EPC, Cause, EXL and the original v0 and v1 through the Allegrex COP0 registers before the guest handler runs. A breakpoint in a delay slot records the branch address and sets the BD bit. The interpreter and dynarec use the same dispatcher. Wasm reaches it through its existing interpreter exits. Both CPU paths support `CFC0` and `CTC0` so SDK-style handlers can recover the preserved registers.

The implementation follows the record layout and dispatch registers shown by uOFW and PSPSDK. Entry permission follows the emulated thread's kernel attribute. The emulated chain ends at zero when all guest handlers are released. Other exception causes, the resident firmware fallback, and physical timing remain open. [uOFW registration and release](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/exceptionman/exceptions.c) · [uOFW dispatch](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/exceptionman/excep.S) · [PSPSDK exception handler](https://github.com/pspdev/pspsdk/blob/7a228d4b86ac4af8105eaf33db9feb0375c727d6/src/debug/exception_asm.S)

## Verification

- The guest regression fails on the missing query import in the baseline. It checks both registration NIDs, kernel permission, relinking and release, and actual handler execution for ordinary and delayed breakpoints. A kernel MIPS ELF validates the same COP0 values and returns through `ERET` in the normal headless loader. Both pass under the dynarec, interpreter and Wasm.
- Seven PSP captures passed on each backend after integrating the concurrent GPU change. They cover `ERET`, delay slots, branch links, load-linked/store-conditional, VFPU prefix branches, GE break and line rendering. The first rendering run lacked a WebGPU adapter in the sandbox. The repeat used the Apple M1 Max adapter. The production build, 1,204 unit tests and 12 serving tests passed.
- A portable state probe saved a guest after exception delivery, then ran the handler and verified its saved v0 and cleared EXL after restoring on each backend.
- The audit moves the older placeholder to partial behavior and includes three newly audited 6.60 imports. It reports 417 pending pairs, comprising 348 unregistered imports, three placeholders and 66 partial implementations.

The published build at `2fbd73b0` passed the complete interpreted integration suite in six shards using Deno 2.9.9 on Apple M1 Max. The shard counts were 248, 114, 114, 113, 113 and 113, for 815 of 815 cases. This included the enabled PSP fixtures and standalone WebGPU and networking suites.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
