# Continue MPEG playback when the guest supplies the next pass

## Problem

After [fixing the UMD imports](./2026-12-20-formula-one-umd-replacement.md), Formula One 06 could reach the race menu and then freeze at zero FPS. The uninstrumented player stopped on the animated car even before the track loading screen. The same problem reproduced under tracing.

## Investigation and change

The main thread polled `sceMpegGetAvcAu` at `0x089b6c44`. The PSMF stream size was 641,024 bytes (313 sectors). The video reader had consumed 313 sectors and declared EOF. The game had already written 569 sectors and the entire 256-sector ring was occupied by data for the next pass. The first queued sector began with the MPEG pack start code. Reopening the reader at the oldest queued sector restored the menu immediately. A probe that removed the size limit also let us reach the grid, but dropping that limit would defer the last picture of a non-looping clip.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceMpeg.cpp#L1513-L1546) feeds the media engine from ring puts. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMpeg.java#L2892-L2917) likewise handles guest writes through the callback. Keep the PSMF size as the end of one pass. Each finished track can open a fresh reader when its own cursor reaches a sector-aligned program boundary and the guest has supplied a new pack there. Keep the handle, decoder and cumulative ring counters intact. Do not rewind the disc or replay cached bytes.

## Verification and limits

- Before the change the second tagged AVC picture returned `ERROR_MPEG_NO_DATA`. The two-sector regression now covers a queued repeat, a true end of input, a subsequent refill across a ring wrap, and the number of reusable sectors.
- Build, 419 unit tests, the isolated-server check, six media persistence tests and 35 PSP MPEG and PSMF player cases passed.
- A cold boot reached the ninth pass of the animated menu in Chrome. The reader had advanced to byte 5,497,239. Cross reached race setup at 60 FPS. From Start Race, the first loading sample was at 9.1 seconds and the Catalunya grid was visible at 15.9 seconds. The car responded to acceleration. We observed 180 vblanks in 3.016 seconds and the lap clock moved from 28.0 to 37.9 over 10.003 host seconds at 24–25 FPS.
- The check covers repeated same-size programs with a fresh pack on a sector boundary. Concatenating different-length clips, audio across loop boundaries and full races still need testing.

## Screenshots

Chrome at 2×, Spanish menus and a new unsaved profile. Wait on the race menu and press Cross once. Before, the car froze and the setup never opened. After, the default driver and Catalunya appeared. Both samples were taken about two seconds after pressing Cross.

![Before, Formula One 06 after choosing Quick Race](./images/2026-12-20-formula-one-mpeg-loop/before.png)

![After, Formula One 06 after choosing Quick Race](./images/2026-12-20-formula-one-mpeg-loop/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
