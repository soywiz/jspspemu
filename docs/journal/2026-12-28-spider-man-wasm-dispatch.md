# Profile linked Wasm dispatch after the VRAM transport change

## Investigation

Replayed the European Spider-Man 3 encounter from slot 1 in Chromium with WebGPU at 4× and xBRZ, applying the same input from vblank 8818 through 8944. Used the current build with the [packed VRAM transport](2026-12-28-spider-man-packed-vram-ranges.md).

The profiled replay took 2,977 ms, including 618 ms in synchronous GE enqueue waits. It produced 378 enqueues, 156 presentations including the lead-in, and the previous capture. The CPU profile attributed about 166 ms to Wasm entry trampolines, 105 ms to generated JavaScript function construction, and 37 ms to polling VRAM page ownership. The GPU worker spent about 164 ms in draw uploads. These samples overlap the two workers and do not add up to elapsed time.

## Tail dispatch comparison

The current compiler directly tail-calls only blocks in the same compiled region. Other exits return to the Wasm dispatcher, which resolves the current table slot. The prototypes tried tail-calling through the same shared table, once for fixed targets and once for both fixed targets and register jumps. They used the caller's remaining budget, checked for an empty table slot, and retained the callee's full-PC and budget guards.

| Worker path | First-load median | Second-load median |
| --- | ---: | ---: |
| Current dispatcher | 2,869 ms | 2,609 ms |
| Indirect tail calls for fixed targets | 3,005 ms | 2,714 ms |
| Indirect tail calls for fixed and register targets | 3,200 ms | 2,783 ms |

Two independent launches per path replayed the scene twice. All 12 windows matched the enqueue count, presentation count, and captured pixels. The Wasm block cache remained enabled. The extra tail calls made both alternatives slower, so the existing linker remains in use.

## General JavaScript closure comparison

Another prototype compiled the full generated function inside a JavaScript factory, then captured its arguments in that factory. This removed the bound callable for all generated regions. One trial presented 154 images instead of 156 and both captures from that launch differed from the control. The other launch matched the control's capture, with first-load and second-load times of 2,870 and 2,516 ms. Across the two control launches the corresponding medians were 2,825 and 2,599 ms. The two samples with differing captures were excluded from the comparison, and the general generated-function binding was retained.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
