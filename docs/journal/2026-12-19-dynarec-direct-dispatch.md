# Call compiled CPU regions directly

## Problem

The generated call sites and the outer CPU dispatcher called a wrapper to check whether their destination needed compilation on every entry. Even after joining loop tails, the Attica combat profile still showed over two million compiled region entries per second. The earlier cache size experiment made little difference.

## Change

Keep the same link object for each address. Its entry point compiles the region on the first call and installs the result before executing it. Invalidating a region resets the entry point and advances its revision, so existing links see the change. The public execute method still supplies the active kernel clock for callers that omit it.

## Verification

- The new regression counted six calls through the wrapper before the change and zero afterward. It exercises cold and warm calls, replaces the callee's delay slot, then checks the result through the original caller.
- The build, 268 unit tests, server isolation, 27 PSP cases each with the JavaScript dynarec and interpreter, and nine cases on Wasm passed.
- At 2× with Fast and the JavaScript dynarec, the first six wall seconds from a cold slot 2 restore reached 82.2% of real time. A first attack interval still dipped to 95%. Reloading the fight and repeating four attack sequences yielded 98.2%, 99.3%, 99.9% and 99.5% in consecutive six-second windows, at about 22–24 presented frames per second. These percentages compare emulated time with wall time. Neither the clock nor the frame limit changed.
- A separate eight-second recording in the same encounter showed all 167 new surfaces in increasing order and no switches to the RAM canvas across 959 samples. The original flashes and reversed frames did not recur. This covers the opening fight, and the timing can vary with host load and freshly encountered code.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
