# Finish Ad Hoc handlers across dynarec import boundaries

## Problem and change

The standalone `net/adhoc/timing` PSP capture timed out on the JavaScript dynarec. State transitions went through, but the test collected no CONNECT, DISCONNECT or SCAN events. A separate MIPS ELF recorded entry to the handler and proved that it never reached the instruction after the nested `sceKernelGetSystemTimeWide` import. Interpreter and Wasm completed the same handler.

The JavaScript inline-call entry point ran only one compiled region. A guest import deliberately ends a region, so neither the handler's post-call stores nor its return ran. The inline entry point now follows the regular dispatcher with a bounded region count, as the other engines already do for inline execution. The guest regression registers a real Ad Hoc handler, observes CONNECT and verifies the timestamp stored after the import. [PSP timing test](../../data/pspautotests-disabled/tests/net/adhoc/timing.c) · [PPSSPP 29f0a23 Ad Hoc handlers](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L5140) · [Jpcsp 00ac4d6 Ad Hoc handlers](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocctl.java#L480)

## Verification

- The targeted test failed only on JavaScript before the fix and all 30 focused tests passed afterward. The separate MIPS ELF also reached its post-import marker through the normal Node launcher on all three engines. The browser player ran the ELF on JavaScript dynarec and the worker's guest RAM held the CONNECT event, the 1,330,721 microsecond timestamp and the post-import marker. The first browser probe relied on stdout, which the player did not capture, so the repeat inspected guest RAM before the ELF exited.
- The standalone `net/adhoc/timing` capture passed on JavaScript dynarec, interpreter and Wasm. Paired basic Ad Hoc and the nested and delivery callback captures passed. The wider paired network timing capture returned higher PDP polling medians than the PSP reference in the JavaScript run. That difference remains open.
- After rebasing onto `7da56386`, the build, 1,553 unit tests and 14 local server tests passed. The standalone timing, nested callback and callback delivery captures passed again on each of the three engines. The interpreter run initially selected a nonexistent `threads/callbacks/basic` fixture. The existing nested and delivery fixtures and the power capture passed in a separate run. The pinned inventory retains 542 pending library/NID pairs.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
