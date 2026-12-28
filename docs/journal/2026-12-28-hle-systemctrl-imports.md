# Redirect a loaded PSP module import through SystemCtrl

## Changes

- `sctrlHookImportByNID` looks up a function in a loaded module's own bounded import table. It supports the current NID, the earlier kernel NID, a same-segment guest function, and the explicit return immediate defined by the ARK ABI. A user-to-kernel redirect requires an existing guest syscall registration. The code commits the two stub words and invalidates their instruction and data caches. [ARK-5 import hook](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/src/hooknids.c) · [PPSSPP module linking](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelModule.cpp)

## Verification

- Both guest modes first failed at the missing import. After adding the handler, the initial JIT test dispatched just one block and stopped at the jump target. With the normal CPU executor, both modes show an already executed firmware version query redirected to a benign guest function and then to an explicit immediate. They also verify errors for an absent NID, a bogus descriptor, an unaligned target, and an unregistered kernel target.
- The build, 1013 unit tests, and 12 local server tests passed. `modules/unresolved/unresolved`, `modules/queryinfo/queryinfo`, and `modules/loadexec/loader` passed on both engines. ARK's legacy NID resolver tables and calls redirected from inside HLE implementations remain outside this import-table handler.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
