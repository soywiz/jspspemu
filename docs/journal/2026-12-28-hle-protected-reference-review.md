# Review the remaining unclassified HLE imports

## Investigation

The pending inventory contained 42 unclassified module/NID pairs. The pinned references include implementation bodies for some of these entries, but their behavior depends on an authenticated session, a caller privilege model, or a firmware device interface. Several others validate arguments and return without performing the requested operation.

- The NP DRM, AMCTRL, PAUTH, and tagged firmware resource entries require a compatible authenticated container or license context. The existing ordinary module loader and savedata helpers serve different interfaces. [Jpcsp LoadExec](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/LoadExecForUser.java) · [PPSSPP NP DRM](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/scePspNpDrm_user.cpp)
- The firmware block loader opens the encrypted device path and checks device permission before loading and splitting the caller's block. A plain load could return a module ID while skipping the required device operation. Both generic semaphore interfaces also lack a verified guest command contract. [uOFW module loader](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/loadModule.c)
- Jpcsp validates the Syscon reset request and logs it. Firmware sends a physical reset command. PPSSPP stores a reported user level for SystemCtrl, while ARK changes ThreadMan privilege state. Both entries require additional guest behavior to reproduce their firmware contracts. [Jpcsp Syscon](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceSyscon.java) · [PPSSPP SystemCtrl](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/SystemCtrl.cpp) · [ARK-5 SystemCtrl](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/src/sctrl.c)

## Verification

Compared `hle:compare --pending --json` before and after against PPSSPP `29f0a23` and Jpcsp `00ac4d6`. All 419 pending module/NID pairs retained their registration state. The resulting list has 411 unregistered entries, five local placeholders, three partial local implementations, and a review reason for every entry. `git diff --check` passed. This change only updates review evidence.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
