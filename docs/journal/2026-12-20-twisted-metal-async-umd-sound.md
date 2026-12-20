# Pace asynchronous disc reads so gameplay sound effects start

## Problem

Twisted Metal: Head-On (UCES00018) played music in the Big Blue Stadium story match. After the countdown, driving and firing produced silence on the effects channel. Chrome at 2× still presented 128 frames in 4.256 seconds. The SAS mixer ran and the guest polled its end flags, but requested no new voices. Channel 1 contained 117 silent blocks in 5.4 seconds while channel 2 had 232 non-silent blocks. A second check after respawning found 49 silent blocks.

## Investigation

[PPSSPP's timing setting](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1925-L1981) includes this game. Its [I/O module](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceIo.cpp#L1193-L1201) estimates 4.2 bytes per microsecond on that path. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L2270-L2286) also accounts for the transfer size when publishing the result.

The game queued a 7,294,976-byte asynchronous level read before loading sound banks. The previous timing allowed completion in about 73 ms from cache. Pacing both kinds of disc read brought back gunfire and impacts, but added unnecessary latency to the small blocking reads. Changing only async timing was sufficient in a fresh run, with 104 non-silent effects blocks and 131 new voices in 4.8 seconds.

## Change and risk

Use the UMD transfer rate for asynchronous reads on disc0, disc1, umd0 and umd1, bounded by the bytes remaining in the file. The existing guest deadline accounts for time already spent fetching data. Keep the 100 µs minimum, raw device sector result units and the timing of all other devices, writes and synchronous reads. No game-specific check or change to mixing. Games that issue large asynchronous disc reads can take longer to load. This is a throughput estimate with no seek model.

## Verification

- The new cached ISO test failed before the change at 8,518 µs for 64 sectors. It checks the guest completion clock and return units for both sector and byte access.
- The build, 431 unit tests, isolated-server check and 20 PSP I/O and UMD cases passed.
- A fresh run with the built code recorded 103 non-silent effects blocks out of 103 and 207 music blocks in 4.807 seconds at 30 FPS. A later pass still had 69 of 69 non-silent effects blocks. Listening to the isolated effects channel confirmed weapon fire.
- Exited to the title, re-entered Story and started the same arena again. Channel 1 had 98 non-silent blocks out of 98 over 4.56 seconds, with 85 SAS voice starts. Gunfire and explosions were audible in the isolated channel. Other arenas and extended sessions remain unverified.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
