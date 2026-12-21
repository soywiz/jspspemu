# Read the mirrored depth filter margin from a packed color target

## Problem

The profile menu and quick race in Midnight Club L.A. Remix (ULES01144) both read 2,048 bytes at `0x04754000` after the last visible depth row. The palette texture's two filtering rows overlap four 256-pixel rows of an RGBA5551 effect at `0x04156000`. The two pitches differ and eDRAM mirror 3 rearranges 32-byte runs. A linear texture copy would sample the wrong words.

## Change

For a one- or two-row margin, resolve the run addresses at capture time. Use the packed 16-bit plane when one live color write covers the whole interval. Append the halfword offsets to the palette and use them in both the GPU lookup and saved texture data. Choose the index width per strip since the main depth plane contains one index per 32-bit word. Retain the RAM fallback for partial ownership and the wrapped top edge.

## Checks and limits

- The new WebGPU case recorded one unwanted download before the change. It now checks zero downloads before serialization, GPU output against CPU palette lookup, all saved indices, and a later single-word overwrite.
- Build, 545 unit tests, four server checks, 16 WebGPU restoration cases, 42 edge cases and 19 PSP graphics fixtures passed.
- Profile management now has zero canvas downloads and presented 218 frames in 5.001 seconds, up from 160. The quick race went from 97 to 118 in 5.001 seconds. Only the small depth probe remained. The race advanced 1.969 seconds of PSP time, still well below real time.

## Screenshots

Same slot 3 starting grid with JavaScript, both workers, 4× and interpolation off. The race clock differs by one hundredth of a second.

![Before, Midnight Club L.A. Remix filter margin on the starting grid](./images/2026-12-21-midnight-club-la-filter-margin/before.png)

![After, Midnight Club L.A. Remix filter margin on the starting grid](./images/2026-12-21-midnight-club-la-filter-margin/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
