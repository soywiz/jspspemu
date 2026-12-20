# Leave GE row padding resident during software scanout

## Problem

A CPU profile of the opening movie in MediEvil showed the display's vblank update blocking on a GE read. The guest decoded a 480-pixel movie into alternating RGBA8888 buffers at 0x04000000 and 0x04088000. The buffers have a 512-pixel stride. The CPU replaced 1,920 bytes every 2,048 bytes. Reading a single range through the final pixel also requested the 128 untouched bytes between each pair of rows.

I initially checked whether the player was failing to find a resident display surface. The two surfaces had the right dimensions, stride and format. The CPU had actually written the visible pixels so displaying the old GE surface would have shown the wrong frame. The unused columns were all that remained of the earlier draw. Resolving those columns forced a canvas download, followed by another full color upload when the GE selected that buffer again.

## Change

Pass the byte pitch and visible row width with a pitched display read, including the existing single request between CPU and GE workers. After excluding CPU overwrites, disregard a GE interval only when the entire interval lies inside the unused part of one row. Keep those bytes pending so future CPU reads or a shifted display can still retrieve them. Use the existing read path for contiguous rows, main memory and non-linear reads spanning mirror runs.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L1942-L1967) checks the visible rectangle against the stride when looking up an offset display. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceDisplay.java#L279-L286) also distinguishes buffer width from the dimensions drawn.

## Verification and limits

- The split-worker regression initially downloaded a snapshot when only padding remained. It now checks one request, zero downloads, the visible colors and a subsequent shifted display that does require a download. The first pixel assertion compared raw alpha against opaque LCD output. The corrected assertion checks the distinct red values. A local-memory test checks a nonzero origin, a write crossing into the next visible row and an ordinary CPU read of the last hidden byte.
- Alternated the local worker bundles in isolated Chrome. In the first 17.5-second startup comparison, downloads fell from 699 to 3. Repeated with a checksum of every changed software frame over 18.3 seconds. All 268 checksums matched in order. Downloads and full color uploads each fell from 715 to 3. Time spent acquiring the display view averaged 3.965 ms over 759 reads before and 0.387 ms over 760 reads after. Six seconds of the following Spanish story movie produced 180 changed frames, 360 display reads, zero downloads and zero full color uploads.
- This change still synchronizes with the GE when required. It does not remove the 16-bit guest depth read in Dan's Crypt or establish full gameplay speed. If a surviving interval crosses a row boundary, the code keeps the conservative read even when the write itself has a different pitch.
- The build, isolated server, 394 unit tests, 37 standalone WebGPU tests and 42 PSP display, MPEG and GPU cases passed.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
