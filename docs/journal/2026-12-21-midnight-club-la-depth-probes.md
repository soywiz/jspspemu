# Share one depth readback between nearby visibility samples

## Problem

The four-car Los Angeles quick race in Midnight Club L.A. Remix (ULES01144) queried two 16-bit values per frame. The first pair at `0x0412af92` and `0x0412878a` maps to (249,99) and (245,105) in the depth buffer. One pixel was cheap to transfer but the second query downloaded both full planes. Chrome recorded 94 one-pixel reads and 94 reads of 512 × 544 in 5.006 seconds.

## Change

Cache one window of up to 32 × 32 samples on each large immutable depth snapshot. Only the requested halfwords become CPU-owned. Merge those intervals and fall back to the full read for a miss, an overlapping byte or a fragmented write. Small effects still download once on first use.

## Checks and limits

- The nearby probe test got the bulk sentinel before the fix. Its first mock also combined overlapping X and Y bits for X above 255. Using addition corrected that fixture. Checked two eDRAM translations, screen edges, later CPU writes and a partial byte overwrite.
- Build, 545 unit tests, four server checks, 16 WebGPU restoration cases and 19 PSP graphics fixtures passed.
- Repeating the acceleration test produced 97 presentations in 5.001 seconds, one 32 × 32 read per frame and zero full-plane reads. This is only 19.4 FPS versus 18.8 previously. Guest time advanced 1.618 seconds. The GPU still synchronizes for each first probe and a separate 256 × 320 download remains.

## Screenshots

Both captures resume slot 3 at 4× with JavaScript, the CPU and GE workers and interpolation off. Traffic is moving and the captures differ by 0.15 seconds on the race clock.

![Before, Midnight Club L.A. Remix at the start of a quick race](./images/2026-12-21-midnight-club-la-depth-probes/before.png)

![After, Midnight Club L.A. Remix at the start of a quick race](./images/2026-12-21-midnight-club-la-depth-probes/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
