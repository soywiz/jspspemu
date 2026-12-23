# Juiced 2 rear reflections and remaining race slowdown

## Finding

The dark geometric pattern on the rear bumper appears in both JSPspEmu and PPSSPP Web. I imported the same native test profile into a separate local PPSSPP instance and entered the HIN invitation race with the same car and view. The shape and position of the reflected scenery match.

On JSPspEmu, the pattern also survives at 1× and with synchronous framebuffer readback. The 1× and 4× observations use slot 4 at vblank 53786, 30 vblanks after restore. A precise-blending comparison timed out at both scales before that frame, so it did not contribute to the comparison.

## Related framebuffer behavior

The race uses 256-pixel RGB565 render targets at 0x04154000 and 0x04165000. The latter starts 136 rows into the former's 272-row address range. PPSSPP documents this overlap in its fix for the game's separate bloom problem. The matching bumper pattern gives no evidence that the overlap corrupts that surface in JSPspEmu. [PPSSPP issue 7295](https://github.com/hrydgard/ppsspp/issues/7295), [PPSSPP framebuffer manager](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/FramebufferManagerCommon.cpp#L920-L958).

## Verification

- The first race presented about 11 FPS at 4× in isolated Chrome with an Apple Metal WebGPU adapter.
- A 4.6-second profile of the same race recorded about 1.8 seconds inside synchronous canvas reads on the GE worker. The emulator worker spent about 4.1 seconds idle. The remaining performance work should follow those readbacks.
- A second trace found the reads in VRAM snapshot materialization. The RGB565 passes progressively extend the initialized scissor rows, causing many small CPU uploads and downloads of much larger source snapshots.
- Moved the game image from `3. slow-and-visual-artifacts` to `5. slow` based on the verified scene. Other visual effects and later races remain unverified. The library check found all 29 originally untested images in their assigned folders.

## Execution metadata

- Date — 2026-12-24
- Provider — OpenAI
- Model — gpt-6.2-sol
