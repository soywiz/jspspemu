# Compile VFPU exponentials and negative reciprocal inside Wasm

## Problem and change

Compiled `VEXP2` called a JavaScript helper for each vector. `VREXP2` and `VNRCP` left compiled code entirely. The emitter now uses the existing VFPU exponent table and fixed-point interpolation in Wasm for both exponentials. `VNRCP` flips the input sign and uses the existing reciprocal table. Inherited prefixes still use the CPU's prefix-aware math path. The exponential function is compiled once and called through the dispatcher's existing math entry.

[PPSSPP's VFPU dispatch](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L662-L680) uses the VFPU math tables and applies the negative sign to the reciprocal. [Jpcsp's implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2172-L2230) uses host floating-point operations. The checked-in PSP exact fixture establishes the result bits for the emulator's table implementation.

## Verification

- Both regression cases rejected calls to the old unprefixed math helper. The current variants pass in shared and headless Wasm. They check all exponential interpolation segments, signed zeros and denormals, both infinities and NaN signs, range endpoints, overlapping registers, and prefixes in return delay slots.
- The web build passed. The unit suite passed 1,271 tests and the serving suite passed 12. Five PSP fixtures passed with both Wasm and the interpreter: `exact`, `nan_gen`, `specials`, `prefix_consume`, and `overlap`.
- Six warm Node samples of 800,000 quad instructions each reduced the median for `VEXP2` from 79.14 to 11.97 ms, for `VREXP2` from 149.09 to 12.02 ms, and for `VNRCP` from 105.48 to 10.00 ms. All output words matched. The new loops advanced without interpreter instructions.
- The first two browser comparisons imported the exponential function in every module. Twenty-two of 24 restored Spider-Man 3 combat windows matched 126 frames, 378 enqueues and the reference canvas. Matched warm medians were 2.465 and 2.487 s versus 2.456 and 2.461 s in the controls. Both candidate exclusions were reloads, one with fewer frames and one with a different final image.
- Importing the function only into modules that used it kept the byte count unchanged for 6,144 synthetic entry blocks without exponentials. The measured median emission time stayed within 0.5 ms of the control. That variant ran a little slower in the browser. A three-way repeat gave a matched cold median of 2.653 s and warm median of 2.481 s through the existing math entry. The corresponding control medians were 2.647 and 2.482 s. All 12 windows from these two paths matched, and the longest interval was 28.7 ms. The selective-import variant matched 5 of 6 windows and its warm median was 2.503 s. The replay comparisons ran during the integration suite. Spider-Man 3 remains below real-time speed in this scene.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
