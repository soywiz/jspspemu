# Compile load-linked and store-conditional in Wasm regions

## Problem

`LL` and `SC` stopped Wasm emission. A loop starting with `LL` could remain in the interpreter even after its region had been analyzed, and a branch with `SC` in its delay slot could also leave Wasm.

## Change

Emit the effective address inside the block and invoke the existing `CpuState` memory helpers. They preserve the interrupt sequence associated with the load link, the PSP data cache, and the success flag written to the source register by `SC`. The transfer publishes pending VRAM writes before it touches the guest bus, as the existing unaligned store transfers do. The surrounding code and control flow stay in the Wasm region.

The PPSSPP interpreter also tracks a link bit and uses it to decide whether to write the destination. Jpcsp's interpreter models the load and store but reports unconditional success. The existing PSP `cpu/lsu/llsc` capture covers the behavior preserved here. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L419-L454) · [Jpcsp interpreter](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/LsuState.java#L199-L212)

## Verification

- The regression failed before the change because no Wasm block could execute the sequence. It now covers the delay slot, both memory modes, cached store visibility, a failed store after clearing the load link, and zero compiled JavaScript regions.
- The web build, 1,237 unit tests, 12 serving tests, and five PSP fixtures passed. The five fixtures covered load-linked and store-conditional, cache maintenance, branches, ERET, and Allegrex encodings on Wasm and the interpreter.
- A local headless loop of 240,000 linked increments produced the same guest words in both builds. With coherent guest RAM, warmed median execution time dropped from 11.09 to 4.25 ms across ten samples per build. With the PSP data cache enabled, medians were 13.88 and 12.40 ms and sample ranges overlapped. These measurements exclude compilation. No game-specific frame-rate gain was measured.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
