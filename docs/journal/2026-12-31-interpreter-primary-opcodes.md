# Reduce cold Wasm stalls with smaller interpreter decoders

## Investigation

Type-0 disc 1 interpreted more than 700,000 guest instructions in the interval ending at the third vblank of a fresh combat restore. The Wasm compiler worker was active throughout that interval. A prototype compiled pending blocks synchronously after repeated visits. Three high-threshold trials took 230–234 ms for their longest interval, within the control's 229–234 ms range. Lowering the threshold compiled up to 188 blocks synchronously and raised the peak to 264 ms. Checking displaced entries earlier in Wasm dispatch, adding an extra fast switch for common opcodes, and reusing the compiled cycle check also overlapped the control. Splitting the interpreter switch into smaller decoders consistently reduced the longest interval.

## Change

Select one interpreter handler using the six-bit Allegrex primary opcode. Build smaller secondary switches with the existing decoder and use the same instruction implementations for singleton opcodes. The interpreter still fetches the live guest word and sets the instruction register before dispatch. The Wasm worker, emitted blocks and scheduler retain their existing behavior.

## Verification

Each cold result comes from a fresh browser context with the same starting checkpoint and input sequence. The warm result is the second restore in that context. Each run advanced 140 guest vblanks at 4× Apple WebGPU. Type-0 and Shin Budokai used xBRZ. MediEvil used native textures. Wasm reported zero JavaScript recompilations and zero Wasm failures in every run.

| Scene and browser | Longest cold interval, control / change | Warm FPS, control / change |
| --- | ---: | ---: |
| Type-0 combat, WebKit | 231–233 / 211–218 ms | 28.7–29.1 / 28.7 |
| Type-0 combat, Chromium | 299 / 285 ms | 29.2 / 29.2 |
| MediEvil Crypt, WebKit | 171 / 157 ms | 58.9 / 58.9 |
| Shin Budokai rematch, WebKit | 131 / 111 ms | 58.9 / 58.8 |

Both WebKit Type-0 warm game crops and both Chromium crops matched exactly. The WebKit cold captures showed the same fight with a different animation or camera position at the last presented frame. MediEvil's warm crop matched exactly, as did Shin Budokai's cold crop. The Shin Budokai warm comparison differed at 407 pixels out of 562,680 in the game crop. These checks cover sampled scenes. A cold hitch remains visible and installed Safari remains untested for this change.

The production build passed. The added unit check compares the executed handler against the shared decoder across all primary opcodes, representative words for all 258 instruction definitions, and 4,096 deterministic word patterns. All 1,775 unit cases and 14 browser-server tests passed. Nine selected PSP integration cases covering encodings, integer operations, branch delay slots, instruction and data caches, and VFPU branch hazards passed with both engines. The full interpreter run was still in progress at publication, with the full Wasm run queued immediately after it.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
