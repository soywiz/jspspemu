# Preserve a PSP guest procedure through a SystemCtrl trampoline

## Changes

- `sctrlHENHijackFunction` can redirect straight-line procedures in loaded PSP code and return the callable 20-byte trampoline defined by ARK. The handler validates guest ranges, address segments, overlapping storage, and the two instructions copied into the trampoline. Both SystemCtrl library exports resolve this guest-code behavior. [ARK-5 trampoline](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/src/sctrl_hen.c) · [PPSSPP trampoline](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/SystemCtrl.cpp)
- The ledger records partial local behavior for both exports. PPSSPP also relinks imports that dispatch directly to a generated HLE export thunk. Those calls have a separate dispatch path in JSPspEmu.

## Verification

- Both guest modes first failed at the missing import. They now execute a loaded procedure, install its replacement, and call the original through the returned trampoline. The regressions check overlapping storage, a PC-relative prologue, and a user output pointer in kernel memory.
- The build, 1025 unit tests, and 12 local server tests passed. `modules/cutrel/cutrel`, `modules/startresult/startresult`, and `modules/queryinfo/queryinfo` passed on both engines. Kernel-mode trampolines were outside this guest fixture's coverage.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
