# Kernel reboot callback exports

## Change

- Implemented `sceKernelSetRebootKernel` and `sceKernelRebootKernel` in `SysMemForKernel`. Registration stores the guest routine and its global pointer. Invocation forwards the supplied argument and returns the guest result. A zero registration clears the routine and a call without a routine returns the firmware's kernel error.
- Jpcsp dispatches the registered guest routine, matching the uOFW implementation. JSPspEmu uses its existing guest interop path to preserve caller registers across the routine and returns an address error for unmapped or misaligned code.

## Verification

- Both guest engines originally failed at the missing reboot import. Their regressions now execute two MIPS callbacks, observe forwarded arguments and the registering global pointer through actual guest writes, and check signed return values, replacement, clearing, and invalid addresses.
- Build, 893 unit tests, and 12 local server tests passed. Four PSP sysmem fixtures passed on the JIT and two passed on the interpreter. The pinned inventory fell from 522 to 520 unresolved candidates.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
