# Keep a depth clear when later batches are clipped out

## Problem

The Rotterdam firefight in Resistance: Retribution waits for WebGPU to map the translated depth plane at almost every guest vblank. A warmed trace at 4× spent about 824 ms waiting for those maps and 29 ms processing the resulting VRAM reads. The translated plane is 512 pixels wide with a 480-pixel clear rectangle.

The last depth clear in the sampled submissions is a through-mode sprite with Z equal to zero. Five later batches select a depth-writing pipeline. All five are rejected during geometry preparation in the captured sequences, so they encode no draws. Target selection had already discarded the recorded clear rectangle before the driver made that decision.

## Change

Keep the recorded clear on the same depth attachment until the driver encodes a draw that can write depth. An attachment change still invalidates it. When a pending halfword lies within the recorded rectangle, the GE can resolve it through the existing clear-value path without waiting for the GPU map. The immutable snapshot still supplies depth outside the rectangle and retains the original eDRAM ownership and CPU-overwrite rules.

PPSSPP enables the software depth rasterizer for Resistance, another way to provide the guest with synchronous depth values. The recorded clear only answers pixels the WebGPU driver can already prove. [PPSSPP compatibility configuration](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/assets/compat.ini#L1892-L1895)

## Verification

- The new driver regression fails before the fix. At 4×, it draws a sprite clear followed by a clipped depth writer and verifies the clear in translated VRAM. A subsequent visible writer invalidates the known clear and supplies its new depth.
- The readback regression proves that a mapped snapshot is still required outside the rectangle and that a covered halfword can return without awaiting it.
- Replayed slot 4 from vblank 37,205 in isolated Chrome with the dedicated Wasm backend and xBRZ textures. All samples presented 177 frames during 180 guest vblanks and generated zero JavaScript regions. At 4×, warm normal runs went from 4.588–4.592 s to 3.893–4.009 s. Normal cold playback went from 5.068–5.080 s to 4.556–4.659 s. The longest warmed normal vblank interval fell from 46–48 ms to 35–36 ms. Longest cold intervals overlapped. Warm turbo took 4.557 s before and 3.890 s after.
- In a separate warm trace, the GE spent 820.8 ms waiting for 137 maps in the control and 55.8 ms waiting for 24 maps with the fix. Returning individual depth values raised synchronous GE requests from 178 to 980, while time in those requests fell from 882.4 ms to 123.1 ms in the CPU trace.
- All 2,146 guest VRAM halfword values matched in order and at the same guest vblank, including reads served directly by VRAM. Individual requested addresses varied between replays, including between two runs of the control.
- The production build, 1,178 unit tests and 12 serving tests passed. The first Wasm integration shard passed 155 tests, including the standalone WebGPU suites. Eight additional PSP cases passed, covering depth precision, eDRAM swizzling, transfers, rectangles and depalettization.
- Resistance stays in the slow tier. The warmed scene presents about 44–45 FPS at 4×.

## Profile after the fix

A 500 µs Chrome worker profile of the same warmed replay with xBRZ sampled 277 ms in the CPU's GE mailbox wait, including about 140 ms resolving VRAM and 106 ms in list synchronization. The comparable [earlier profile](2026-12-28-resistance-render-profile.md) sampled 869 ms in that wait. GE command processing and geometry preparation still appeared among the active samples. A single check with texture scaling off sampled 268 ms in the mailbox wait and shortened the profiled replay from 3.856 s to 3.807 s.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
