# Register PSP system event handlers used by Maplus

## Problem

Maplus Portable Navi reached its title screen after USB module loading, then reported `sceKernelRegisterSysEventHandler` as unimplemented. Its guest module imports both registration and unregistration.

## Change

Implement the guest-linked handler list with registration, unregistration, and the two query functions. Registration saves the caller's global pointer, clears the busy byte, and prepends the handler. Removal preserves remaining links and reports busy or absent entries. The traversal terminates on invalid or circular guest links.

The handler layout and list behavior were checked against [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/HLE/sceSysreg.cpp), [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceSysEventForKernel.java), and the recovered emulator implementation. Event dispatch needs its own guest callback coverage.

## Verification

- The regression failed before the change because the kernel library was missing. It now verifies the handler NIDs, global pointer, links, duplicate and busy cases, and loop termination.
- All 703 unit cases and 12 isolated-server cases passed. The browser build succeeded.
- In Chrome at 4×, Maplus accepted Start, passed handler registration, and reached a new missing import, `SysclibForKernel.memset` (`0x10F3BB61`). Map interaction remains unverified.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
