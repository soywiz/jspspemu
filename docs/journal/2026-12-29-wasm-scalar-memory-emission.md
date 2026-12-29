# Emit scalar Wasm memory operations directly into the block

## Problem

On the first restore of two MediEvil checkpoints, the interpreter ran the guest while new Wasm blocks compiled. At 4× with WebGPU and xBRZ textures, the second resumed vblank took about 112 ms in Dan's Crypt and 215 ms in the Graveyard. The instrumented Graveyard interval included 131 ms interpreting about 822,000 guest instructions, 20 ms executing compiled Wasm, 13 ms analyzing regions, 4 ms waiting for synchronous GE calls, and 1 ms instantiating modules.

## Change

Append scalar memory instructions to the existing Wasm block body. The emitter also supplies a separate instruction body for branch delay slots, which lets the branch keep control over when the access runs. Both forms use the same emission code for coherent RAM, the PSP memory bus, and VRAM.

## Verification

- In Node 25.8, re-emitting a captured MediEvil compiler workload of 10,398 entries took 164–167 ms before the change and about 151 ms with direct emission. These are medians from alternating process launches, each with ten timed iterations. Both versions emitted identical modules totaling 4,247,448 bytes.
- A separate byte-for-byte comparison generated 1,008 entries in each of the coherent RAM and memory bus configurations. It covers byte, halfword, word, unaligned word and COP1 accesses, including zero registers, signed offset boundaries and delay slots. WebAssembly validated every module in both builds.
- The production build, 1,352 unit tests and 12 serving tests passed. Twenty PSP hardware fixtures passed in each of the Wasm and interpreter backends. They cover load and store behavior, delay slots, the instruction and data caches, COP1, VFPU, DMA and WebGPU transfers.
- Replayed 120 guest vblanks after restoring the same checkpoints at 4× in four clean headless Chrome profiles using the Apple WebGPU adapter. Each launch restored the checkpoint again in the same worker. Both versions generated zero JavaScript regions and reported zero Wasm failures or dialogs. Each window presented 117–118 frames.

| Scene | Longest cold interval, control | Longest cold interval, direct memory emission | Longest interval on repeat, direct memory emission |
| --- | ---: | ---: | ---: |
| Dan's Crypt | 110–111 ms | 111 ms | 22–23 ms |
| Graveyard | 212–214 ms | 203–227 ms | 24–28 ms |

The browser runs show overlapping cold timing. The measured improvement is in emission time. MediEvil remains in the slow category. These replays cover the two recorded routes.

## Investigation notes

- Restricting Chrome to its baseline Wasm compiler left the Graveyard's cold interval at about 217 ms. Two compiler workers measured about 212 ms. Both trials were close to the 215 ms instrumented control.
- Dispatching back to ready Wasm entries at interpreted branch targets measured about 241 ms. Smaller compiler batches measured about 234 ms. Neither trial improved the Graveyard restore.
- A prototype captured active block entries before writing a fresh Graveyard save. The first open of that save measured a 45 ms maximum with the profile and 52 ms without it. This was a single saved position with a different execution path from the existing checkpoint. The prototype was left out.
- Reusing small constant and local-access byte arrays emitted identical Wasm. Its headless generation times overlapped the control, so that variant was left out.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
