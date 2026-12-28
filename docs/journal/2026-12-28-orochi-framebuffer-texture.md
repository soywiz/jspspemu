# Keep the Orochi Saga's clamped display quad on the GPU

## Investigation

The European King of Fighters Collection booted with the dedicated Wasm backend and reached an arcade match in KOF '94. The Italy and Mexico teams appeared, the life bars and timer advanced and the game responded to the controller. At 4× with default xBRZ texture scaling, two live combat samples gave 11.0–12.2 FPS. Restoring the same match gave about 50 FPS at 1×. The 4× CPU worker was idle for roughly 3.9 of 4.2 seconds. On the graphics worker, `getImageData` accounted for 3.1 of 4.1 seconds.

The draw samples a 512×512 RGBA8888 texture whose base is `0x0414c000`. The current render target supplies 257 rows. The display quad only uses V coordinates 16–240, but the existing top-aligned quad check required a top V of zero. It asked for the whole texture, which crossed into the next eDRAM window and forced the GPU snapshot back through memory.

The initial test worker also opened relative font URLs under its instrumentation directory and stalled during startup with either CPU backend. Running the test worker alongside the regular bundle restored the font path and confirmed startup. This only affected the test harness.

## Change

Accept an inset upper texture edge for clamped RGBA8888 through-mode quads when all top vertices agree on V and the lower edge retains the existing slope bound. Retain the two-row filter margin and use the resident framebuffer capture for the resulting 242 rows. Keep the existing rules for repeating textures and quads with inconsistent top edges. Both reference emulators have paths that bind a framebuffer as a texture while preserving the offset and format constraints. [PPSSPP framebuffer texture binding](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/TextureCacheCommon.cpp#L2621) · [Jpcsp GE texture loading](https://www.javatips.net/api/jpcsp-master/src/jpcsp/graphics/VideoEngine.java)

## Verification

- Restored slot 5 at 4× and replayed the same 49 vblanks with texture reconstruction disabled to isolate the framebuffer change. Both builds presented 47 frames. The interval dropped from 1.737 s to 0.984 s. The two 278,528-byte scanouts had the same checksum at the same guest vblank and the same framebuffer address.
- With the default xBRZ filter, an equivalent short replay improved from 11.2 to 13.3 FPS. The original texture readback was absent from the follow-up profile. The fixed build gave 58.4 FPS over 3.3 seconds of the same fight with texture reconstruction disabled. Turning off the final output filter alone left the rate near 14 FPS.
- xBRZ traced about 50 reconstructions per presented frame. Many used 128×128 CLUT4 textures and the largest sampled atlas was 512×512. This leaves an independent performance issue with the default texture filter.
- The new regression failed before the change and passed afterward. It covers the 242-row resident texture, inconsistent top UVs and repeat mode. The build, 1,134 unit tests, 12 web server checks and five PSP graphics fixtures passed.
- Moved the European ISO from `@untested` to `5. slow` and verified its destination size. The test snapshot stays in the isolated browser profile. Other arcade editions and network modes remain unverified.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
