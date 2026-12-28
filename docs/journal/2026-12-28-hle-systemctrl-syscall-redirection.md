# Redirect registered guest syscall slots from SystemCtrl

## Changes

- `sctrlHENPatchSyscall` lets a kernel guest caller redirect a registered guest syscall to another registered guest routine. It updates slots whose current targets match the source, so repeated redirects follow the live table. Calls continue to use the established guest callback ABI. The review ledger keeps host HLE import redirection pending. [ARK-5 syscall routine](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/src/sctrl_hen.c) · [PPSSPP module linking](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelModule.cpp)

## Verification

- The guest regressions first failed at the missing import in both engines. They now warm an existing syscall slot, exercise repeated redirects including multiple matching slots, and confirm that a user-mode invocation does not change those targets.
- After rebasing onto `f9096072`, the build, 1027 unit tests, and 12 local server tests passed. `modules/unresolved/unresolved`, `threads/callbacks/nested`, and `intr/suspended` passed on the JIT and interpreter. Those captures exercise the adjacent dispatch and callback mechanisms. The direct redirect is covered by the guest fixture.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
