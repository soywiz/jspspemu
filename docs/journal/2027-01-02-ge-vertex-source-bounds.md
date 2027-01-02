# Preserve bounds of GE vertex source views

## Problem and change

The through-mode sprite expander widened its input to the end of the underlying buffer. Its 32-bit view also required the source to start on a four-byte boundary. A byte view with an unaligned start threw a `RangeError` before the renderer could submit the draw. A separate path that copied fewer vertex bytes than a draw reserved left bytes from a previous batch in the unfilled tail.

Keep the original word-copy path for aligned sprite input with enough bytes. For a short or unaligned source, copy the declared sprite range into aligned storage with zeroes in the missing tail. The generated view now spans just the requested sprite bytes. Ordinary vertex copies clear any uncopied portion of their reserved range. This defines the emulator's behavior for truncated views; the tests do not establish PSP hardware behavior on unmapped vertex data.

## Verification

- Both new regressions failed on the previous code. The sprite test threw on its unaligned source, and the draw-buffer test read the old fill pattern in the missing tail. The updated tests cover complete sprites, aligned and unaligned truncated views over nonzero backing bytes, and short and oversized ordinary vertex inputs.
- The build passed, along with all 1,849 unit checks and all 15 server checks. The PSP rectangles, primitive continuation, line strips, triangle strips and 32-bit indices fixtures passed with both Wasm and the interpreter in Deno WebGPU.
- Chrome 159 with WebGPU accepted a 54,000-vertex display list whose source begins at `0x08020002`. Its first and last sprites produced the expected red and green framebuffer samples.
- A 360-VBlank Midnight Club L.A. Remix replay at 4× with native textures and fast-forward presented 358 frames. The final raw capture matched the parent revision byte for byte. The 600-VBlank normal-speed 4× xBRZ replay reached 50.46 FPS on first use and 53.58 on immediate repeat, with longest VBlank intervals of 146.57 and 25.12 ms. Both recorded zero JavaScript dynarec compilations and zero Wasm failures. This verifies compatibility with the tested race segment; its performance remains below the goal.

## Execution metadata

- Date: 2027-01-02
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
