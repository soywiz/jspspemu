# Yield both the guest thread and the dispatcher while Wasm compiles

## Reproduction

Use Chrome on the Mac with Apple WebGPU, 4× rendering, xBRZ, post-processing off, and separate CPU, GE and Wasm compiler workers. Start a fresh browser context for each trial. Restore the same local Type-0 disc 1 checkpoint at guest VBlank 7,268 and replay the next 240 VBlanks. The state provides the guest scene and input start point. Wasm code is first compiled on demand during replay. The first 60 guest VBlanks include startup work. The measurements record guest VBlanks, game presentations and the longest cold interval between guest VBlanks.

## Investigation

After the initial 60 VBlanks, the plaza and first fight advanced at approximately 60 guest VBlanks per second and presented approximately 30 distinct game frames per second. The first fight still had a distinct cold interval of 274–279 ms. In one heavier V8 trace, the CPU worker was active for approximately 313 ms across a 336 ms cold interval. Samples included 56 ms in the GE stall acknowledgement path and 77 ms in interpreted execution while waiting for Wasm. The GE worker spent approximately 226 ms idle over the sampled interval.

Repeating the scene in the same session with the GPU state and compiled Wasm retained produced peak intervals of 28–33 ms. Invalidating only the Wasm instruction cache before restoring the scene again raised the peaks to 197–216 ms. All these replays presented 118 images. Reducing the render scale to 1×, disabling texture upscaling or delaying asynchronous pipeline preparation left the fresh cold interval between 277 and 282 ms. Ordered GE commands, a shared decode window, compiler batch sizes of 8/48/96, decoded-object pooling and interpreter dispatch changes all left peaks near the original range. Changing only the guest thread deadline also gave inconsistent results.

## Change

The dispatcher previously checked a 2 ms budget while Wasm compilation was pending, but an individual guest thread could run for up to 4 ms before reaching that check. Both now use a 1 ms host budget while the dedicated Wasm compiler has pending work. The guest thread still gets 4 ms and the dispatcher still gets 8 ms when the compiler is idle. Guest clock accounting, priorities and thread handoff follow the same code paths. Trials at 0.5 and 0.75 ms showed no repeatable improvement over 1 ms in the fight.

## Verification

| Checkpoint | Parent cold peak | Candidate cold peak | Warm presentations per second |
| --- | ---: | ---: | ---: |
| Type-0 first fight, three alternating pairs | 273.96–279.22 ms | 245.81–254.02 ms | 29.95–29.97 |
| Type-0 first fight, three replays of the rebuilt bundle | 273.96–279.22 ms | 247.06–250.56 ms | 29.96–29.97 |
| Type-0 plaza, VBlank 7,002 | 241.71 ms | 215.77 ms | 29.97 |
| Spider-Man 3 library, VBlank 15,098, two pairs | 188.34–188.58 ms | 186.20–189.11 ms | 60.60–60.78 |
| MediEvil crypt, VBlank 44,900 | 136.31 ms | 132.30 ms | 59.90–59.92 |
| Juiced 2 race, VBlank 12,915 | 169.58 ms | 170.59 ms | 58.56–58.64 |
| WipEout Pure mid-course, VBlank 5,653 | — | 101.34 ms | 59.73 |

The fight presented 118 images per run, with zero JavaScript dynarec compilations and zero Wasm failures. Each of the three paired fight replays and the plaza pair produced pixel-identical final Chrome captures. Juiced 2 sustained at least 55.28 FPS in each 60-VBlank window after the first window on the rebuilt bundle. The replay verifies the tested checkpoint for each title. Additional cold trials are needed to bring the Type-0 fight consistently below 250 ms.

The focused regressions fail on the parent and pass with the change. They verify the guest CPU deadline and the dispatcher yield independently. `npm run build`, 1,833 unit tests and 15 server tests passed. Six PSP hardware fixtures passed with each of Wasm and the interpreter. They cover scheduling, thread rotation, semaphore waits, CPU branches, VFPU prefixes and the GE queue.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
