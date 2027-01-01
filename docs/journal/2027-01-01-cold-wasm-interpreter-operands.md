# Reduce scalar interpreter overhead during Wasm compilation

## Investigation

Spider-Man 3 entered the library checkpoint at guest VBlank 20,058 with a cold interval of about 265 ms in Chrome. A separate instrumented replay counted 390,294 interpreted instructions by the first VBlank and 888,150 by the second. Almost all sampled instructions were in regions whose Wasm was pending. Checking for newly compiled entries inside those regions, changing direct-call speculation, and compiling the first repeated regions synchronously did not consistently reduce the peak. Caching the kernel clock in that loop also lost its small standalone gain when combined with faster operand access.

A fixed dispatcher with its own scalar instruction bodies reduced the peak in scratch runs. Direct register access and a single PC update captured most of the gain while keeping the existing instruction bodies. A separate experiment changed the allocation used to copy instruction words for compiler batches. Its advantage disappeared across the adjacent runs.

## Change

Decode scalar register fields when accessing the register file, including the base register and signed offset for memory instructions. Keep writes to register zero ignored. Move sequential PC advancement and taking the first step of a branch pair into the same method. The method can receive the PC to apply after the delay slot and still clears the scalar FPU compare hazard at the same point.

## Verification

The focused regression observed 15 generic register calls with the original code and zero with the change. It also checked a signed load offset, a word load targeting register zero, signed overflow, and execution of a branch delay slot. The production build, all 1,831 unit tests, and all 15 server checks passed. Ten CPU fixtures passed separately on the interpreter and Wasm, covering ALU, branches and delay slots, FPU hazards, instruction cache, and word loads and stores.

An initial browser comparison paired different build dates and caused the control to use local Wasm compilation. Those timings were discarded. The following comparison used the same compiler worker in both cases and checked that it remained active after each replay.

Each pair restored the same local snapshot into a fresh Chrome session and replayed 240 guest VBlanks at 4× with split workers and xBRZ. The replay used fixed camera input and demand-only Wasm. All runs presented 238 images with zero JavaScript dynarec compilations and zero Wasm compilation failures.

| Library checkpoint | Control longest interval | Updated longest interval | Control FPS after the first 60 VBlanks | Updated FPS after the first 60 VBlanks |
| --- | ---: | ---: | ---: | ---: |
| Guest VBlank 20,058, two alternating pairs | 266.91–267.26 ms | 247.37–256.43 ms | 57.87–58.35 | 57.90–58.14 |
| Guest VBlank 15,098, two alternating pairs | 203.09–212.15 ms | 189.72–193.75 ms | 60.65–60.71 | 60.68–60.69 |

At 20,058 the final captures matched byte for byte. At 15,098 both updated captures matched the first control. The second control differed in a 72×128 pixel area of the animated fight. One updated run still exceeded the 250 ms cold target at 20,058.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
