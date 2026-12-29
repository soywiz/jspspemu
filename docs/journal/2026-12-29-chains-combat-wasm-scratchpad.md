# Keep Chains of Olympus scratchpad traffic in Wasm

## Investigation

Restored the same European release checkpoint during playable combat in Attica (`UCES00842`), after closing the attack tutorial. The scripted input moved Kratos and repeatedly attacked. Both browsers ran on Apple Metal with FSR, FXAA, interpolation and texture scaling disabled. The 4× canvas and color and depth attachments were all 2048 × 1088 with one sample per pixel.

Chromium reached 59.3 FPS after warming up. The original WebKit build reached 46.6 FPS. Its 469 framebuffer flips all presented. A 360-vblank profiling run put about 14.4 ms per image inside the Wasm dispatcher in WebKit, compared with about 8.5 ms in Chromium. These timings include calls made from compiled code. Disabling direct Wasm links reduced warm WebKit throughput from 45.8 to 44.9 FPS in the instrumented run, so direct links stayed enabled.

The original WebKit build called JavaScript for 547,344 scratchpad reads and 248,629 scratchpad writes in a warm 240-vblank trace. It also repeatedly crossed into JavaScript for CACHE function `0x18`, which has no effect in the coherent RAM model. PPSSPP identifies it as dirty-exclusive allocation and omits the operation. Jpcsp's data-cache instruction handler also has no cache effect. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f4/Core/MIPS/Interpreter.cpp#L160) · [Jpcsp instruction handler](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/Instructions.java#L571)

## Change

Access scratchpad byte, halfword and word data directly through the shared Wasm memory. Allow compatible groups of word accesses to share one range check in scratchpad, as they do in main RAM. Retain the bus for MMIO and the existing VRAM ownership checks. Compile CACHE function `0x18` without a host call in coherent mode while charging its guest cycles.

## Verification

The updated trace recorded zero scratchpad calls to JavaScript and still executed the fight with zero JavaScript dynarec regions and zero Wasm failures. In the 600-vblank comparison, warmed WebKit measured 47.1–47.7 FPS with the change and 47.2 FPS in the intervening control. The longest interval was about 49–51 ms on warmed candidate runs and 32 ms in the control. This comparison establishes the removal of the host calls, with similar overall throughput. At 2×, one warmed replay reached 55.1 FPS. The 60 FPS target during gameplay remains open, as does verification in the installed Safari browser.

The scratchpad regression failed on the previous build with nine bus calls. It passes with zero calls for three address aliases, correct alignment and byte contents, and an MMIO alias that still reaches the device. A separate cache regression verifies cycle accounting and an instruction-cache invalidation in the return delay slot. The production web build and all 163 focused Wasm unit tests passed.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
