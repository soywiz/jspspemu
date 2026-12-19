# Separate game flips from PSP clock speed in Attica

## Prompts

> el juego va a 25fps? no va a 30 o 60?

> pues sigue optimizando el god of war hasta que vaya a 60fps ingame sin artefactos, mira cómo lo hace ppsspp

## Investigation

[PPSSPP's GoW hook](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/ReplaceTables.cpp#L1999-L2010) requests a wait after the next syscall. Its 60 FPS setting waits one vblank. This can cap excess flips. Adding that wait cannot make a late frame ready sooner.

Measured the first fight in Attica from slot 2 with CPU and GE workers in a local browser build. Tried a temporary Wasm block compiler sharing the guest RAM with the JavaScript dynarec. It reduced the main thread's cost from roughly 35 to 26 ms per flip in early samples. The main thread spent more of its time waiting for the GE. The compiler stays out of the default build pending more work on correctness and throughput.

## Verification

A twelve-second sample starting four seconds after restore at 2× recorded 59.3 vblanks, 24.1 SetFrameBuf calls with immediate sync and 24.1 list waits per second. The main guest thread used 623 ms/s and the waits took 348 ms/s. The renderer submitted 538 times a second and spent 357 ms/s resolving submission waits. These intervals overlap across workers. They must not be added as independent frame costs.

Animation, the number of enemies and compilation warmup affect these figures. Neither the clock percentage nor a display refresh proves that the game produced a new image.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
