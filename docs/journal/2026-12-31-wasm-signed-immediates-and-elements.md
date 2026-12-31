# Streamline signed Wasm immediates and table elements

## Investigation

Replayed 420 guest vblanks after restoring the same Shin Budokai Arcade rematch in headless WebKit with WebGPU at 4×, xBRZ, and dedicated CPU, GE, and Wasm compiler workers. The control presented 58.75 FPS after the cold restore and 59.57 FPS after restoring again in the same session. The longest interval was 125 ms in a graphics trace. Its first render transfer began about 80 ms into the interval and kept the CPU waiting about 31 ms. A separate trace counted 127,606 interpreted instructions by the first vblank while demand compilation was active. It measured 0.38 ms for the longest individual module installation. The compiler worker ran concurrently with the emulator, so its work overlaps these intervals.

A Node profile of 244 recorded MediEvil compiler requests identified signed immediates and packing the table element section as measurable emission costs. The signed encoder still used an iterative append for three- to five-byte immediates. Packing the element section built a temporary array per compiled entry before flattening the arrays.

## Change

Write canonical signed LEB128 bytes for all 32-bit widths directly. Append the compiled entry's element segment to one section buffer. The section retains the same table offsets, function indices and ordering. The existing encoding test now covers both sides of the signed three-to-four- and four-to-five-byte boundaries.

## Verification

The 244 recorded requests produced byte-identical valid modules and entry lists in both coherent shared RAM and memory-bus mode. The shared run emitted 6,016,268 bytes and the bus run emitted 3,755,766 bytes. Alternating fresh headless WebKit workers measured 158–159 ms before and 148–152 ms after for the first emission-only pass. Median subsequent passes took 120 and 113 ms, respectively. With browser compilation included, the first passes completed in 200–208 ms before and 191–199 ms after.

Two alternating fresh-browser pairs per engine ran 140 guest vblanks from the same Shin Budokai checkpoint at 4×. The WebKit cold maximum was 124–125 ms before and 124–130 ms after. Chromium measured 97–99 ms before and 99–100 ms after. Every pass produced zero JavaScript dynarec entries and zero Wasm errors. Warm throughput reached about 59 FPS in the best pair on each engine. All four Chromium game crops and both crops in the first WebKit pair matched exactly. The second WebKit pair differed at 2,413 pixels in the cold crop and 119 in the warm crop out of 513,000. The faster emission did not measurably reduce the first gameplay hitch. Installed Safari remains untested for this change.

The production build passed. Both backend checks passed 1,771 unit tests, 14 server checks, and eight selected PSP tests covering integer operations, branches, delay slots, instruction cache and VFPU behavior. The full Wasm and interpreter integration runs on `e93d00c9` passed 834 cases each.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
