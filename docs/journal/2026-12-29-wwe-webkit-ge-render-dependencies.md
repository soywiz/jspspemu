# Locate the remaining WebKit frame delays in WWE 2006

## Replay

Restored the European WWE SmackDown vs. Raw 2006 exhibition checkpoint in headless WebKit and Chromium on Apple WebGPU. The replay measured 480 guest vblanks after a 60-vblank lead-in and presented 240 frames. It used the dedicated Wasm backend at 4× with FSR, FXAA and frame generation disabled.

## Stall-address updates

In the detailed WebKit trace, 11,598 port commands arrived while a draw was pending. Delivery took a total of 2.66 s and the GE handled those updates in 105 ms. The corresponding Chrome trace recorded 11,506 commands, 0.97 s in delivery and 152 ms in GE handling. A separate WebKit trace classified 11,612 pending-draw updates as requests for a list queued behind the current list.

PPSSPP validates the list ID and completion state before updating the stall address and scheduling list processing. Jpcsp updates the selected list's address in a synchronized section. A shared exchange therefore has to preserve list identity and visibility before that list can start. [PPSSPP stall updates](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/GPUCommon.cpp#L716-L731) · [Jpcsp stall updates](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceGe_user.java#L634-L648)

Keeping the exchange open across a draw in the current list barely changed the number of ordered port commands. Including the queued producer reduced those commands from roughly 12,700 to 1,100–1,500 and the measured stall waits to 0.72–0.81 s. That trial ran at 25.98–26.22 FPS in turbo and 25.13–26.24 FPS at normal speed. The CPU waits overlapped a draw that still had to finish before the next list could execute. The shared exchange prototypes stayed outside production.

## Render dependencies

The timed GE run recorded 46,169 draw calls, including 45,360 draws triggered by a `PRIM` dependency. These counters include the lead-in. Canvas acquisition, encoding the display copy and canvas submission together took 19–40 ms. Waiting for preceding groups of GPU commands took 4.54–4.66 s. The trace recorded no mapped framebuffer readback waits.

| WebKit scratch configuration | Turbo FPS | p95 guest vblank interval |
|---|---:|---:|
| Current renderer | 25.43–26.27 | 57.2 ms |
| Keep the 32-submission group across flips | 25.64–26.81 | 56.5–57.9 ms |
| Copy directly to an RGBA8 canvas | 25.95–26.83 | 56.0–56.9 ms |
| Allow up to 128 submissions across flips | 26.15–27.35 | 42.1–43.3 ms |
| 128 submissions and shared queued updates | 25.40–25.89 | 44.4–44.8 ms |

The 128-submission trial retained the existing 8 MiB upload cap. It cut aggregate fence waits to 2.30–2.42 s and raised enqueue waits from 0.70–1.12 s to 2.53–3.12 s. Warm final images matched byte for byte for the ordered control, direct canvas copy and both fence-only trials. Each replay generated zero JavaScript CPU regions and reported zero Wasm failures.

## Change

The sampled `PRIM` commands were four-vertex triangle strips drawing to a 512-pixel-pitch RGBA5551 framebuffer with a scissor ending at x=479. Their textures begin at byte 960 in each row, at framebuffer offsets `0x003c0`, `0x103c0`, `0x203c0` and `0x303c0`. The old dependency check treated each entire pitched texture as a contiguous interval, including the framebuffer pixels between its rows.

Use the sampled row width for narrow linear direct-color textures when the texture and render target have matching pitches. A row starting in the render target's padding can only skip the barrier if the whole sampled row fits there. Keep the existing overlap checks for incompatible pitches, swizzled textures, swizzled eDRAM mirrors, and overlapping rows.

## Verification

The regression failed when the old code reported a dependency on a texture stored wholly in row padding. It passes with the fix, and still detects dependencies for a texture row that crosses the pitch, a mismatched pitch, swizzled reads, and a scissor that writes into the sampled columns.

WebKit presented 240 frames at 29.97–29.98 FPS in normal mode and 54.67–57.00 FPS in turbo. It performed 809–810 draws including the lead-in, compared with 46,169 in the earlier instrumented runs. The 45,360 draws triggered by the false texture dependency fell to zero. The p95 guest vblank interval in normal mode fell from 54–57 ms to 22.4–23.1 ms.

An unprofiled WebKit replay presented 1,800 frames in 60.06 s, with a 19.3 ms p95 guest vblank interval and two intervals longer than 33.4 ms after the lead-in. Chromium presented 240 frames at 29.98 FPS. WebKit at device scale factor 2 presented 300 frames at 29.97 FPS with FSR and FXAA enabled at 1,714 output pixels high. Each sample used the 4× internal render scale and reported zero JavaScript CPU regions and zero Wasm failures.

WebKit's browser screenshot could show an earlier image after pausing. Direct GPU readbacks of the visible 1920 × 1088 scanout matched byte for byte before and after the fix at guest vblanks 15,219 and 15,939. The hashes differed between those two times.

The production build, all 1,502 unit tests, 14 serving checks, seven Wasm PSP fixtures and 140 WebGPU and PSP integration cases passed. The focused PSP fixtures cover texture dimensions, mipmaps, depth precision, triangle strips, eDRAM mirroring and transfers.

Moved the European ISO from `5. slow` to `perfect` based on the verified exhibition route. The inode and 1,704,394,752-byte file size matched across the move. The browser test covered an offline CPU-versus-CPU match with audio muted. Other modes and audio quality still need coverage.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
