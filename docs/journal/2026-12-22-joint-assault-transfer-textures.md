# Reuse color transfers as textures in Ace Combat Joint Assault

## Problem

The first campaign sortie over Midway ran at 30 FPS but forced one 512 × 544 canvas read for each presentation. The draw samples a 512 × 512 RGBA5551 texture at `0x040cc000`. The game transfers only the first 480 columns of 272 rows, with a pitch of 512 pixels. Checking the sprite bounds alone would still miss the source. It belongs to a pending TRXKICK transfer, separate from the original render target.

## Change

The WebGPU texture capture path now retains an intact transfer at the requested address when its pitch, alignment and format match. Read the pixels from the expanded RGBA plane at the original source offset. Freeze the right margin with a pitched read and the bottom rows from guest memory. A single contiguous read of the right margin would also touch copied pixels on the next line, forcing a download. Upload only the compact margins and place them back at the correct pitch when saving the batch.

The existing fallback handles intervening writes and incompatible views. [PPSSPP considers an equivalent framebuffer for VRAM transfers](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/FramebufferManagerCommon.cpp#L3054-L3072). [Jpcsp preserves the uncopied space between lines](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3523-L3545).

## Verification

- The new texture regression failed on the previous build. It checks 16-bit and 32-bit copies, format mismatch, an overwrite inside the rectangle, changes to both margins and save-state bytes. The WebGPU test checks all 262,144 pixels with a nonzero source column and verifies upload size.
- Build, 585 unit tests, 11 server checks, 19 WebGPU restore tests, 44 edge tests, one strip test and three PSP transfer tests passed.
- In Chrome at 4× with both workers and JavaScript dynarec, created a pilot, saved from the game and reloaded the data after a fresh launch. Restored slot 3 during the first mission. The original build made 126 downloads over 126 presentations in 4.2 seconds. The first run after restarting produced 118 presentations with zero downloads. The repeat produced 126 presentations, 252 vblanks and zero downloads. A further 8.201 seconds of steering and firing produced 246 presentations without a download. Audio callbacks carried nonzero samples.
- Destroyed the first F-4E for 280 points, saved slot 4 and resumed with that score. Later missions, multiplayer and audio fidelity remain unverified.

## Capture method

During the paused flight, a clipped Playwright screenshot coincided with one Chrome screencast frame reporting a 480 × 272 viewport. The DOM stayed at 960 × 544 and the WebGPU output at 2048 × 1088 throughout. An unclipped capture of the same tab kept the screencast at 960 × 544. Used that method for the comparison.

## Screenshots

Same slot 3, F-4E, camera, inputs and 1920 × 1088 rendering. The mission clock differs by 0.03 seconds. Both show the HUD, cloud layer and aircraft during acceleration.

![Before, Ace Combat Joint Assault opening flight over Midway](./images/2026-12-22-joint-assault-transfer-textures/before.png)

![After, Ace Combat Joint Assault opening flight over Midway](./images/2026-12-22-joint-assault-transfer-textures/after.png)

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
