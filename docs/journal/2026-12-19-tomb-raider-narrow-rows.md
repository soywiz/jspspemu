# Compose narrow framebuffer rows for Tomb Raider Legend

## Problem

The first Bolivia checkpoint ran near 17 FPS. The GE read a 512 × 512 RGBA8888 texture at `0x04088000` containing 272 rows of scene color, 136 rows backed by depth and a tail containing other render targets. Filling the last 104 rows through RAM triggered about 50 synchronous downloads and 371 ms of waiting per second. The three surfaces at `0x04154000`, `0x04174000` and `0x04184000` used 256-wide RGBA8888 and 256- and 128-wide RGBA5551.

## Change and investigation

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L1414-L1435) checks byte pitches and rules out a simple multi-row alias when they differ. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3384-L3386) passes the actual texture pitch and format to its image reader. Directly binding a narrow host texture would include the padding between rows.

Generalize the existing RGB565 strip copies to use the native plane for each source format. Copy one vertical strip per guest row in the group. When serializing, repack 16-bit words with the saved stencil alpha. Leave incomplete, unaligned or non-integral groups to the existing memory path. The limit of eight source rows per destination row keeps the number of copies bounded.

## Verification

- The expanded test initially triggered three downloads instead of zero. It checks copy positions and pitches across all four formats and compares every serialized word with a VRAM read.
- Build, 311 unit tests, the isolated server check, 12 selected PSP graphics cases and five standalone WebGPU restore tests passed.
- At 2× with no input, the same ten seconds of test slot 2 (guest time 80.4–90.4) improved from 16.91 to 28.93 presented FPS. No downloads appeared in the steady sample. Slot 1 on the title screen improved from 14.68 to 22.97 FPS over eight seconds. Fixed-factor blending still made thousands of full-screen copies there.

## Visual comparison

Presentation 3 from the same checkpoint was byte-identical across builds. The waterfall and idle animation diverge in later presentations as the frame rate changes.

### Before

![Bolivia checkpoint before reusing the narrow surfaces](images/2026-12-19-tomb-raider-narrow-rows/before.png)

### After

![The same checkpoint, waterfall and HUD with GPU strip copies](images/2026-12-19-tomb-raider-narrow-rows/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
