# Invalidate kernel module code through its RAM alias

## Problem

God of War: Chains of Olympus stopped before the opening text with `Can't call syscall syscall_219: 0x000000db`. A clean launch of the European disc reproduced it under the JavaScript dynarec. The same browser session reached the opening text with the interpreter.

## Change

The syscall trace showed that `sceSAScore` was unloaded and reloaded at the same address. Its old syscall registration was removed, but the cached import still called it. The module loader supplied the kernel virtual range while the dynarec indexed compiled code by the corresponding physical addresses. Range invalidation now normalizes the start using the same address mask as compilation and preserves the byte length. It invalidates both JavaScript regions and Wasm loops that overlap the range.

Jpcsp masks the start before looking up compiled blocks, and PPSSPP forwards the invalidation as an address and length to the JIT. [Jpcsp at 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/compiler/RuntimeContext.java#L1405) · [PPSSPP at d83b456](https://github.com/hrydgard/ppsspp/blob/d83b456398cfbea6f0ecbc90c960d8fff97bd47c/Core/MIPS/MIPS.cpp#L567)

## Verification

- The regression test compiled a kernel import, removed its syscall, wrote its replacement, and invalidated the kernel address. It failed before the change with the old syscall ID and passed afterward.
- The build, 254 emulator unit tests, and the isolated server test passed. The `modules/startoptions/startoptions` PSP integration test passed with the interpreter and with the experimental Wasm backend. The JavaScript dynarec passed `modules/loadrace/loadrace`.
- A headless replay progressed past the former failure. In the browser, the JavaScript dynarec reached the main menu, accepted Normal difficulty, and displayed the opening of the Attica level. Later campaign stages were outside this check.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

## Prompts

```text
god of war ahora no arranca y sale este error:

Uncaught Can't call syscall syscall_219: 0x000000db"\
\
```
