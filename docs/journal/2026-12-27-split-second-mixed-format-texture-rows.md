# Keep mixed-format texture rows resident in Split/Second

## Problem

Near the terminal fence on lap one of Airport Terminal, Split/Second rendered at about 20–22 FPS at 4×. The CPU halfword reads from the earlier part of the race were absent. An eight-second worker trace instead attributed about 2.4 seconds to capturing one 256 × 256 RGBA4444 texture. Its missing middle band typically covered 23 rows. Another render pass already owned the entire band on the GPU as native RGB565 words.

## Change

Use the existing native-word decoder for each fully owned row range where the source framebuffer and the destination texture have different 16-bit formats. The texture can combine those ranges with rows from other snapshots and current VRAM. A partial overwrite still limits the usable snapshot to its surviving complete rows.

## Investigation notes

- The later scene submits more batches, but capture timing identified the expensive work inside batch creation. The RGBA4444 texture and the RGB565 owner had the same address and byte pitch. The source was excluded because its format differed and it only supplied part of the texture.
- The slow span usually began at `0x041f3c00` and read 11,776 bytes. The read had one immutable GPU snapshot owner and resolved it through the synchronous canvas path.

## Verification

- Four eight-second Chrome replays alternated the row reuse off, on, on and off from QA slot 2 at 1920 × 1088. The disabled runs presented 159–160 images at 19.8–19.9 FPS. Both enabled runs presented 238 images at 29.7 FPS. The profiled gap reads fell from 319–321 per run to zero.
- The new WebGPU regression reproduces the download on the previous code. The revised renderer shows the expected colors from the two surviving GPU row bands and the intervening row overwritten by the CPU. All 71 WebGPU edge tests, 33 restore tests, 689 unit tests, 12 server tests and six focused PSP autotests passed.
- The published build repeated the 48-second Airport Terminal drive at 4×. It presented 1,423 frames in 48.12 seconds, or 29.6 FPS. Seven of the eight windows measured 29.8–30.0 FPS and one measured 27.2 FPS. The game continued through the former slowdown and a car crash without a runtime dialog.
- Moved the local Split/Second ISO from `5. slow` to `ingame`. Loading the ISO from its new directory found both QA checkpoints. A cold replay from slot 2 ran at 27.6 FPS for twelve seconds, with 11.26 seconds of guest time elapsed. The remaining events and race modes still need validation before promotion to `perfect`.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
