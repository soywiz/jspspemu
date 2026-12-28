# Run the SystemCtrl module start handler in its guest thread

## Changes

- `sctrlHENSetStartModuleHandler` uses one runtime slot across both SystemCtrl libraries. Registration returns the previous guest function pointer and a null pointer clears the slot. The module start thread runs the active handler with its live `SceModule` descriptor, then resumes the original entry with the prepared arguments and return address. The handler's result is ignored, as in the reference trampolines. [PPSSPP module start](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelModule.cpp) · [Jpcsp module start](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/ModuleMgrForUser.java)
- JSPspEmu has no resident firmware boot sequence in which an earlier system module can install the callback before the initial game thread. The implementation covers modules started through the runtime module manager, including the case of an ordinary PSP executable loading a child.

## Verification

- Both guest modes initially failed at the missing import. The first implementation installed the callback before the worker became runnable. Restoring that saved scheduling state left the worker dormant. Starting the worker before capturing the callback frame preserves its runnable state, and the fixture now bounds its wait for completion.
- The regression loads a PSP ELF through the ordinary module manager, verifies that its entry observed the descriptor written by the handler, and checks its start arguments, status, and start after clearing the handler. `npm run build`, 962 unit tests, and 12 local server tests passed. `modules/startoptions/startoptions`, `modules/startresult/startresult`, and `modules/loadexec/loader` passed on both engines.
- After rebasing onto the concurrent GE matrix changes, the build, 963 unit tests, and 12 local server tests passed. `modules/startoptions/startoptions` and `gpu/exact/lighting` passed on both engines.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
