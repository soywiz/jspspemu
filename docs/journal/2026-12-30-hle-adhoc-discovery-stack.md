# Check caller stack space before ad hoc discovery operations

## Problem

The discovery imports could validate a pointer or change a search on a caller with too little stack. PPSSPP `29f0a23` checks the current stack pointer before any other work and returns `0x80410005`. InitStart requires `0xFE0` bytes of headroom. The other five entry points require `0xFF0`. Jpcsp `00ac4d6` omits these checks in its simplified discovery implementation. [PPSSPP discovery calls](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L5893), [Jpcsp discovery calls](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocDiscover.java)

## Change

All six imports check the calling thread's active stack before reading parameters or changing discovery state. They share the stack-pointer distance calculation with `sceKernelCheckThreadStack`, including for threads running on a temporary extended stack. The exact thresholds come from the pinned PPSSPP reference. The small-stack PSP capture measures these errors in Inet. The discovery thresholds themselves still need a physical PSP capture.

## Verification

- The guest regression originally reported the null argument error before the stack error on all three engines. It now checks the failure below both limits, acceptance at `0xFE0` for initialization and at `0xFF0` for other calls, and the untouched result after a rejected update. The focused suite passed 27 of 27.
- A standalone MIPS ELF opened in the ordinary Node headless loader used `sceKernelCheckThreadStack` to locate the active stack, exercised the six imports at the boundaries and restored the original stack. The JavaScript JIT, interpreter and Wasm all passed.
- The final build passed the solo and paired ad hoc discovery captures and `net/inet/errnothread` on all three engines. The Inet capture verifies that the observed stack error is used by PSP networking and the discovery captures verify the normal-stack path.
- The unit suite passed 1,535 of 1,535 tests and the local server suite passed 14 of 14.
- The production build passed. The pinned inventory still contains 540 pending pairs.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
