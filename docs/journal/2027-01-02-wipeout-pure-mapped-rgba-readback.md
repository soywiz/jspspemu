# Map narrow RGBA framebuffer snapshots in Chrome

## Investigation

The European Vineta K grid and midpoint checkpoints ran near 54 FPS after startup at 4× in Chrome, with split workers, xBRZ and demand-only Wasm. At 2× both ran near 60 FPS. A 4× midpoint trace attributed 3.39 seconds of a 5.74-second window to 298 CPU reads of the same two bytes. In the same window the GE recorded 282 canvas reads of a 256×282 region taking 2.49 seconds. The waits overlap. The grid alternated between RGBA and depth producers, so there were fewer of those large canvas reads.

Separately, changing the packing workgroup to two, eight or sixteen adjacent pixels and encoding three RGBA words as four opaque RGB texels did not yield a repeatable gain. Batching more submissions behind one fence, using only queue uploads and disabling xBRZ left the midpoint around the stock throughput. Mapping the full color rows when requested improved both routes. Prefetching every recently requested snapshot improved the midpoint but slowed the grid. Requiring consecutive presentations with the same snapshot rows avoided much of that extra work.

## Change

At a halfword read barrier in Chrome, copy the existing packed RGBA rows from the immutable GPU snapshot into a bounded pair of staging buffers. Crop the fixed host pitch to the written width when copying the mapped bytes back to the guest. The GE can prepare the same copy in the draw submission after five consecutive presentations request matching rows. The request uses the existing VRAM ownership checks and falls back to the synchronous download if mapping is unavailable. Byte and word accesses can consume a mapped snapshot or use the existing color probe.

## Verification

An initial proof compared a prepared staging buffer after the reference snapshot had been released and could have recycled its storage. The corrected proof retained the original snapshot until the canvas comparison finished. Across the two routes, two Chrome canvas configurations and more than 14 million compared pixels, all RGB and stencil bytes matched. This includes both on-demand and staged maps of the same GPU snapshots.

The focused WebGPU regression fails on the previous build at the missing halfword read preparation. It checks row offsets, low and high halfwords, guest pitch padding, and the five-presentation staging gate with a different value in every snapshot. The build, 1,832 unit tests, 15 server checks, 92 WebGPU edge checks, 42 restore checks and six PSP graphics fixtures on Wasm passed.

| Chrome replay at 4× | Control FPS after the first 60 VBlanks | Updated FPS after the first 60 VBlanks | Longest updated VBlank |
| --- | ---: | ---: | ---: |
| Vineta K grid, 360 VBlanks, two pairs | 54.67–54.73 | 54.90–55.25 | 163.18 ms |
| Midpoint, 360 VBlanks, two pairs | 53.70–54.16 | 58.00–58.65 | 104.67 ms |
| Midpoint, 600 VBlanks, one pair | 55.76 | 59.13 | 105.19 ms |

Each pair used a fresh Chrome session, the same local game state and the same input. The shortest midpoint window after startup in the longer updated replay reached 55.10 FPS. The grid still dropped below 55 FPS in some windows. Every comparison preserved its presentation count. JavaScript dynarec compilations and Wasm compilation failures stayed at zero. The final animated captures varied between runs, including the stock grid controls. Pixel verification compares the two readback methods on the same captured data.

## Execution metadata

- Date `2027-01-02`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
