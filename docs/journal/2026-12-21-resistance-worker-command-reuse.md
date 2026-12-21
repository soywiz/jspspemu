# Keep submitted GE command words stable while the CPU prepares the next frame

## Problem

The mode 3 fix explained one symptom at the Rotterdam window in Resistance: Retribution. Another run from slot 2 selected environment mapping in the middle of drawing walls. In one trace, after the list reached 96,012 words, the GE read a sequence of UVs, colors and floating-point positions as instructions. A coordinate such as 0xc0960a40 changed TMAP. Forcing every mapping mode to use direct UVs would hide the symptom and break real environment maps.

Comparing the words when the worker received the list and when the command cursor reached them showed that **all 30** affected lists in the first sample had changed. The CPU started writing vertices over a previous list while the worker was still drawing. The CPU had already received its enqueue acknowledgement. An experimental copy spanning the first FINISH/END pair avoided 63 false TMAP commands over 622 lists. Searching and copying took a total of 75 ms in that run.

## Change

The fast WebGPU worker now captures the runnable front list before acknowledging a non-stalled enqueue. It reuses one buffer bounded to 512 KiB. Only command fetches and primitive lookahead in that range use the copy. External calls, vertices and image data remain live. A suspended SIGNAL can patch commands before the worker refreshes them. A stall update, break, other guest callback or GE transfer to RAM returns the list to live reads.

[PPSSPP starts processing a runnable list during enqueue](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceGe.cpp#L433-L439). [Jpcsp distinguishes a bounded instruction reader from external targets](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/PspGeList.java#L389-L405). The copy is a scheduling approximation for our asynchronous worker.

## Verification and limits

- Before the fix a synthetic overwrite after enqueue changed TMAP to 0x960a40. It now remains zero. The same test checks that stalled and precise lists observe the new command. Separate cases cover a SIGNAL handler patch and a TRXKICK into later commands.
- Build, 482 unit tests, two server checks, 55 standalone WebGPU cases and 26 PSP fixtures covering list execution, callbacks, transfers and rendering passed.
- From the same slot 2, the built worker avoided 22 false texture mode changes in 919 presentations with no corrupt TMAP seen. A separate uninstrumented session retained the detail through the effect and saved slot 4. A cold load of slot 4 resumed shooting. The scene still ran at roughly 13–16 FPS at 4×.
- A game rewriting submitted commands without synchronization may see earlier values in fast mode. Stalled, queued, head-inserted, unterminated and oversized streams retain live reads. An embedded FINISH/END pair can shorten the captured range. Old saves can already contain damaged register state.

## Screenshots

Same slot 2 and 4× settings, no input through the particle burst. The timing of muzzle flashes, smoke and subtitles differs. The uniform and bricks retain their texture detail on the right side of the window and in the foreground.

![Before, Rotterdam window after the particle burst](./images/2026-12-21-resistance-worker-command-reuse/before.png)

![After, Rotterdam window after the particle burst](./images/2026-12-21-resistance-worker-command-reuse/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
