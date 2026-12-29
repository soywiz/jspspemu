# Read pitched RGB565 transfers from the native WebGPU snapshot

## Investigation

After the [untextured mesh optimization](2026-12-29-shattered-memories-wasm-and-color-transfer.md), Silent Hill still issued one read from `0x04170000` per presented frame on the first snowy street. The transfer read 128 RGB565 pixels for 256 rows with a 2,048-byte source pitch. The synchronous canvas route downloaded a 512 × 256 RGBA view, then the CPU converted it back into guest RGB565. A warm 4× run attributed 1.56 s of a 1.65 s cumulative transfer interval to the canvas read, including the wait for earlier GPU commands.

Four geometry proposals were compared on the same 240-frame route. Reusing the reciprocal, skipping viewport projection for a proven interior vertex, and expressing power-of-two scales by their float exponent bits all stayed within the warm control interval of 4.210–4.237 s. CPU clipping in place of GPU-pulled strips took 4.446–4.462 s and produced a different final image. Those changes stayed out of the renderer.

An initial Wasm scheduling trace found a 185 ms gap at the second resumed vblank at both 1× and 4×. The CPU spent about 11–12 ms decoding regions and under 0.2 ms in synchronous GE waits on that frame. A separate sampling run attributed about 61 ms to the Wasm dispatcher and measured under 2 ms of synchronous module instantiation. The measurements do not separate the time of compiled blocks from the engine's compilation work. A larger run that mixed Wasm compiler variants and the interpreter stopped when the browser worker closed, so there is no timing result from that run.

## Change

The first implementation passed a hint from a transfer that submitted pending draws. In the game the relevant target had already been submitted when the GE reached `TRXKICK`, so the hint never staged a map and the replay stayed at 56.5–56.6 FPS. A later trial missed the transfer by checking for 16-bit packets. The GE can copy RGB565 contents in four-byte groups.

Remember repeated pitched transfers into packed RAM. When a new wide-pitch RGB565 snapshot covers the recent source rectangle, stage its already packed 16-bit color plane in the same submission. Consume one prediction per transfer. The worker awaits the map before resuming the display list. Copy rows back with the guest pitch and leave their padding intact. The existing pending-write rules still preserve CPU stores and resolve other snapshots. The buffer belongs to the framebuffer and is reused. Unmatched rectangles and map failures retain the normal snapshot path.

PPSSPP handles downloads from an active framebuffer as a separate transfer path and Jpcsp detects whether the source is in its active render surface. Both preserve the guest transfer bounds and pitch. The new path uses the existing native PSP packing formula. [PPSSPP block transfer](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/FramebufferManagerCommon.cpp#L3230) · [Jpcsp source transfer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3487)

## Verification

An address-specific trial reached 59.8–59.9 FPS warm at 4×. Three final screenshots had a different fingerprint from the controls, so a separate run compared both readback paths on the same immutable snapshots. The comparison covered 840 snapshots and 110,100,480 RGB565 pixels with zero differing words. The instrumented run's final screenshots matched the controls.

On the production path, two warm replays measured 59.86 and 59.90 FPS at 4× on the same 360-vblank route, compared with 56.48 and 56.68 FPS on the previous build. The warm p95 frame interval fell from 19.7–20.2 ms to 18.1–18.2 ms. WebGPU staged the native plane for 418 of 421 observed transfers per warm replay, with 32–36 ms spent inside the transfer read over the whole run, down from 4.05–4.10 s. The map now accounts for the required GPU wait before the transfer, so the change in that callback alone does not measure total savings. The scaled output fingerprints still varied between some runs. The immutable snapshot comparison validates the packed pixels independently of presentation timing.

The new WebGPU regression first failed because the old framebuffer returned without mapping the native plane. It checks a four-byte-group GE command with an offset rectangle inside a pitched RGB565 target, transfers those words into RAM, and verifies that the unrequested image and row padding survive.

A longer 1,200-frame route with steering averaged 58.52 FPS at 4×. Its slowest 120-frame window was 56.96 FPS. The doctor's office reached 59.93 FPS at 4×, and the 360-frame street route at 1× reached 59.98 FPS. These three measurements had no frame interval above 33.4 ms after the 60-vblank lead-in, no Wasm compilation failures, and zero JavaScript dynarec regions. The longest interval during the lead-in was 166 ms on the 4× street run and 270 ms in the office. The longer route and resume stalls keep the game in the slow category.

- Unit suite 1,293/1,293 and isolated web server 12/12.
- Standalone WebGPU framebuffer suite 35/35.
- PSP graphics fixtures 8/8 on each of Wasm and the interpreter. Coverage includes block transfers, invalid and overlapping transfers, VRAM mirrors, RGB565 blending, render targets, copies, and indexed color decoding.
- Production web build passed.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
